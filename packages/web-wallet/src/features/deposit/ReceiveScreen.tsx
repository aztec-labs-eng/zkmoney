import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useAccountContext, useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import { Network } from "@obsidion/sdk"
import {
  AmountChipRow,
  Card,
  DoubleCheckIcon,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
  TextField,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { useCopy } from "../../ui/hooks"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useRegistrationEscalated, useTagPresentationPending } from "../onboarding/webRegistration"
import { accountNeedsInit } from "../onboarding/accountSetup"
import { getSipaDepositGateway, type DepositAddress, type DepositStage } from "./sipaGateway"
import { useL1Wallet } from "./l1Wallet"

const STAGE_LABEL: Record<DepositStage, string> = {
  resolving: "Deriving your deposit address",
  proving: "Proving it's yours",
  broadcasting: "Publishing it to the network",
  connecting: "Connecting your wallet",
  minting: "Minting test tokens",
  sending: "Sending from your wallet",
  confirming: "Waiting for L1 confirmation",
  done: "Done",
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** Map raw errors to something a user can act on (esp. the stale-identity resolve revert). */
function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/UserNotFound|User not found/i.test(msg)) {
    return "This @tag isn't registered on the current network — your saved login is likely from a previous deployment. Clear site data and claim again."
  }
  return msg
}

/**
 * Receive funds via SIPA (Add funds): connect an L1 wallet and transfer the
 * deposit token to a self-derived address for THIS wallet's
 * `<tag>.<ensDomain>`. The deposit is discovered and credited automatically
 * (the Home sync loop). The derived address is also shown for manual/other-
 * wallet sends.
 */
export function ReceiveScreen() {
  const navigate = useNavigate()
  const config = getConfig()
  const isSandbox = config.network === Network.SANDBOX
  // A string (not the object) so the resolve effect below doesn't re-fire every
  // render — loadWalletIdentity() returns a fresh object each call.
  const handle = loadWalletIdentity()?.handle
  // The gate is effectful, not cosmetic: while the registration is unconfirmed, deriving and
  // publishing a deposit address for a name that may be lost must not happen at all.
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { contractService } = useContractServiceContext()
  const gateway = getSipaDepositGateway()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })

  const [deposit, setDeposit] = useState<DepositAddress>()
  const [amount, setAmount] = useState("")
  const [mint, setMint] = useState(isSandbox)
  const [phase, setPhase] = useState<"form" | "depositing" | "sent">("form")
  const [stage, setStage] = useState<DepositStage>()
  const [publishing, setPublishing] = useState(false)
  const { copied, copy } = useCopy()

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0

  useEffect(() => {
    fireEvent("deposit_sheet_opened")
  }, [])

  // `fresh` derives and broadcasts a new address instead of serving the cached one — an
  // in-browser proof plus a broadcast, so it is only ever user-initiated.
  const resolveAddress = useCallback(
    (fresh = false) => {
      if (!handle || !obsidionWallet || !contractService) return
      // Funnel timing: `elapsed` spans start → address; `stageLap` measures each gateway stage (the
      // "proving" stage lap is the ZK resolution proof, the headline number). A cached republish
      // never fires "resolving", so `cached` is the pre-warm hit signal.
      const elapsed = lapTimer()
      const stageLap = lapTimer()
      let sawResolving = false
      fireEvent("address_resolve_started", { fresh })
      const onStage = (next: DepositStage) => {
        if (next === "resolving") sawResolving = true
        fireEvent("deposit_resolve_stage", { stage: next, prev_stage_ms: stageLap() })
        setStage(next)
      }
      // `stage` is cleared per terminal branch, never on the outer chain: `depositAddress` settles
      // as soon as the address is known, while the publish behind it keeps reporting stages. A
      // single outer `finally` would clear the stage before those arrive and leave it stuck on the
      // last one forever — which disables the refresh control below for the rest of the mount.
      gateway
        .depositAddress(obsidionWallet, contractService, handle, { fresh, onStage })
        .then((next) => {
          fireEvent("address_resolve_succeeded", {
            duration_ms: elapsed(),
            cached: !sawResolving,
            fresh,
          })
          setDeposit(next)
          // The address is usable immediately; publishing is what makes it sweepable, so it gets
          // its own indicator rather than blocking the address behind a spinner.
          if (!next.published) {
            setPublishing(false)
            setStage(undefined)
            return
          }
          setPublishing(true)
          const publishLap = lapTimer()
          next.published
            .then(() => fireEvent("address_published", { duration_ms: publishLap() }))
            .catch((e) => {
              fireEvent("address_publish_failed", {
                duration_ms: publishLap(),
                code: failureCode(e),
              })
              showReportableError(e, "deposit:publish", { message: friendlyError(e) })
            })
            .finally(() => {
              setPublishing(false)
              setStage(undefined)
            })
        })
        .catch((e) => {
          fireEvent("address_resolve_failed", { duration_ms: elapsed(), code: failureCode(e) })
          showReportableError(e, "deposit:resolve", { message: friendlyError(e) })
          setStage(undefined)
        })
    },
    [gateway, handle, obsidionWallet, contractService],
  )

  // A first-ever publish batches the account's setup call, which needs a WebAuthn assertion — and
  // `navigator.credentials.get()` without user activation is refused outright by some browsers, so
  // that one case waits for a click instead of auto-resolving. The click yields the same single
  // transaction either way; only the trigger differs. Undefined until the check settles, so the
  // screen never briefly offers the wrong one.
  const [needsGesture, setNeedsGesture] = useState<boolean>()
  useEffect(() => {
    if (!obsidionAccount) return
    let cancelled = false
    const check = () => accountNeedsInit(obsidionAccount)
    check().then((v) => {
      if (!cancelled) setNeedsGesture(v)
    })
    return () => {
      cancelled = true
    }
  }, [obsidionAccount])

  // Once per mount, not once per `resolveAddress` identity: every derivation costs a proof and one
  // sponsored-broadcast slot, so a context value re-identifying must not silently buy another.
  const resolved = useRef(false)
  useEffect(() => {
    // The claiming gate is effectful, not cosmetic: while the registration is unconfirmed, no
    // address may be derived or published for a name that may be lost. It never consumes the
    // once-per-mount ref, so pending → settled re-triggers the auto-resolve without a remount.
    if (claiming || needsGesture !== false || resolved.current) return
    resolved.current = true
    resolveAddress()
  }, [resolveAddress, claiming, needsGesture])

  if (claiming) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title="Add funds" leadingIcon="back" onLeading={() => navigate("/")} />
        <Card>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
              textAlign: "center",
              padding: "18px 8px",
              color: "var(--text-secondary)",
            }}
          >
            <span>
              Your @tag is still being claimed — deposit addresses become available once it settles.{" "}
              {escalated
                ? "This is taking longer than usual."
                : "This usually takes about a minute."}
            </span>
            {/* The gate is closed until the claim settles, and web has no background re-sign —
                the claim page is where the status check and the start-over live. */}
            <button
              type="button"
              className="zkm-btn-reset zkm-type-body-sm"
              style={{ color: "var(--accent-green, #6c9)" }}
              onClick={() => navigate(handle ? `/claim/${handle}` : "/claim")}
            >
              Check on your claim
            </button>
          </div>
        </Card>
      </div>
    )
  }

  const runDeposit = async () => {
    if (!handle || !validAmount || !obsidionWallet || !contractService || !deposit) return
    setPhase("depositing")
    const elapsed = lapTimer()
    try {
      const res = await gateway.deposit(obsidionWallet, contractService, {
        target: deposit,
        amountDisplay: parsed.toString(),
        from: l1.account ?? undefined,
        mint,
        onStage: setStage,
      })
      setDeposit({ address: res.address, name: res.name })
      setPhase("sent")
      // Display units are whole-token, so bucket the integer part with decimals 0.
      fireEvent("deposit_funded", {
        duration_ms: elapsed(),
        amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
      })
    } catch (e) {
      fireEvent("action_failed", { action: "deposit:send", code: failureCode(e) })
      showReportableError(e, "deposit:send", { message: friendlyError(e) })
      setPhase("form")
    }
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="Add funds"
        leadingIcon={phase === "sent" ? "close" : "back"}
        onLeading={() => navigate("/")}
      />

      {/* The click IS the address request — one tx behind it sets the account up, claims the
          sponsored fee subscription and publishes the address. It exists only because the passkey
          prompt inside that tx needs a user gesture to be allowed at all. */}
      {needsGesture && !deposit && !stage && (
        <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
          <GlassRowCard>
            <span className="zkm-type-card-title" style={{ color: "var(--text-primary)" }}>
              Get your deposit address
            </span>
            <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
              Your first one comes with a passkey confirmation — it activates your account and your
              free sponsored fees in the same transaction. It only happens once.
            </span>
          </GlassRowCard>
          <PrimaryGradientButton title="Continue" onClick={() => resolveAddress()} />
        </div>
      )}

      {/* The init check is a chain read; hold the surface until it settles rather than flashing
          the funding form at someone about to be shown the passkey card instead. */}
      {phase === "form" && needsGesture === undefined && (
        <div style={{ display: "flex", justifyContent: "center", padding: "40px 0" }}>
          <Spinner size={20} />
        </div>
      )}

      {/* Also shown while the address itself is being generated: that runs an
          in-browser proof and a broadcast, so the screen would otherwise sit blank for seconds. */}
      {(phase === "depositing" || (stage && !deposit)) && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "40px 0" }}>
          <Spinner size={20} />
          <span style={{ fontSize: 15 }}>{stage ? STAGE_LABEL[stage] : "Working…"}</span>
        </div>
      )}

      {phase === "sent" && (
        <>
          <div style={{ textAlign: "center", padding: "40px 0 16px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 24, fontWeight: 700, margin: "16px 0 6px" }}>Deposit sent</h1>
            <p
              style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}
            >
              It’ll appear in your balance shortly — the deposit is swept and claimed automatically.
            </p>
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton title="Back to wallet" onClick={() => navigate("/")} />
          </div>
        </>
      )}

      {phase === "form" && needsGesture !== undefined && !(needsGesture && !deposit) && (
        <>
          <div style={{ textAlign: "center", padding: "20px 0 8px" }}>
            <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 8px" }}>
              Deposit from Ethereum
            </h1>
            <p
              style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}
            >
              Connect an L1 wallet and send the deposit token — it lands in your private balance
              automatically, no gas or setup for you as the recipient.
            </p>
          </div>

          <div style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 12 }}>
            {!l1.account ? (
              <PrimaryGradientButton
                title={l1.connecting ? "Connecting…" : "Connect wallet"}
                isLoading={l1.connecting}
                onClick={l1.connect}
              />
            ) : (
              <GlassRowCard>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Icon name="link" size={18} color="var(--text-secondary)" />
                  {l1.accounts.length > 1 ? (
                    // Send-from picker over the permitted accounts. In-app because the
                    // wallet only emits accountsChanged for already-permitted accounts —
                    // its own active-account switch is invisible to this origin otherwise.
                    <select
                      value={l1.account}
                      onChange={(e) => l1.selectAccount(e.target.value as `0x${string}`)}
                      style={{
                        flex: 1,
                        fontSize: 13,
                        fontFamily: "monospace",
                        background: "transparent",
                        color: "inherit",
                        border: "none",
                        outline: "none",
                      }}
                    >
                      {l1.accounts.map((a) => (
                        <option key={a} value={a} style={{ color: "#000" }}>
                          {short(a)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span style={{ flex: 1, fontSize: 13, fontFamily: "monospace" }}>
                      {short(l1.account)}
                    </span>
                  )}
                  <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    {l1.wrongChain ? "wrong network" : `chain ${l1.chainId}`}
                  </span>
                  <span
                    role="button"
                    onClick={l1.switchAccount}
                    style={{ fontSize: 12, color: "var(--accent-green, #6c9)", cursor: "pointer" }}
                  >
                    Add account
                  </span>
                </div>
              </GlassRowCard>
            )}
            {l1.account && l1.wrongChain && (
              <PrimaryGradientButton
                title={
                  l1.connecting
                    ? "Switching…"
                    : `Switch to ${isSandbox ? "the sandbox network" : config.l1Chain.name}`
                }
                buttonStyle="dark"
                isLoading={l1.connecting}
                onClick={l1.switchNetwork}
              />
            )}
            <TextField
              label="Amount"
              placeholder="0.00"
              inputMode="decimal"
              value={amount}
              onChange={setAmount}
            />
            <AmountChipRow
              values={[5, 10, 25, 50]}
              selectedValue={validAmount ? parsed : undefined}
              onSelect={(v) => setAmount(String(v))}
            />

            {isSandbox && (
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 13,
                  color: "var(--text-secondary)",
                }}
              >
                <input type="checkbox" checked={mint} onChange={(e) => setMint(e.target.checked)} />
                Mint test tokens first (sandbox faucet — connect the anvil deployer account)
              </label>
            )}
          </div>

          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title="Deposit"
              isDisabled={!l1.account || l1.wrongChain || !validAmount}
              onClick={runDeposit}
            />
          </div>

          <div
            style={{ borderTop: "1px solid var(--border, rgba(255,255,255,0.08))", paddingTop: 16 }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                color: "var(--text-secondary)",
                fontSize: 12,
                marginBottom: 8,
              }}
            >
              <span style={{ flex: 1 }}>Or send manually to this address</span>
              <span
                role="button"
                onClick={() => !stage && !publishing && resolveAddress(true)}
                style={{
                  fontSize: 12,
                  color: "var(--accent-green, #6c9)",
                  cursor: stage || publishing ? "default" : "pointer",
                  opacity: stage || publishing ? 0.5 : 1,
                }}
              >
                {stage || publishing ? "Generating…" : "Refresh address"}
              </span>
            </div>
            {deposit ? (
              <GlassRowCard>
                <div
                  style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
                  onClick={() => deposit && copy(deposit.address)}
                  role="button"
                >
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      fontSize: 13,
                      fontFamily: "monospace",
                    }}
                  >
                    {deposit.address}
                  </span>
                  <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
                </div>
              </GlassRowCard>
            ) : (
              <div style={{ display: "flex", justifyContent: "center", padding: 12 }}>
                <Spinner size={16} />
              </div>
            )}
            <div style={{ color: "var(--text-secondary)", fontSize: 11, marginTop: 8 }}>
              {publishing
                ? "Publishing to the network — safe to copy and share now; deposits are swept once it lands."
                : `${
                    deposit ? `For ${deposit.name}. ` : ""
                  }Single-use — reopen for a fresh one, so senders never share an address.`}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
