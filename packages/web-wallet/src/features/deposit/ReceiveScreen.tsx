import { useCallback, useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { renderSVG } from "uqr"
import {
  useAddressScreening,
  useAztecContext,
  useContractServiceContext,
  useScreener,
} from "@obsidion/front-core"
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
import { useBack, useCopy } from "../../ui/hooks"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useRegistrationEscalated, useTagPresentationPending } from "../onboarding/webRegistration"
import { getSipaDepositGateway, type DepositAddress, type DepositStage } from "./sipaGateway"
import { useL1Wallet } from "./l1Wallet"
import { amountExceedsBalance, InsufficientL1BalanceError } from "./l1DepositTokenBalance"
import { useL1TokenBalance } from "./useL1TokenBalance"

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
  const back = useBack("/")
  const config = getConfig()
  const isSandbox = config.network === Network.SANDBOX
  // Phone wallets still can't reach localhost anvil unless you tunnel `VITE_L1_RPC_URL`; the button
  // is offered whenever a project id is set so the WC path can be exercised on sandbox.
  const wcAvailable = !!config.walletConnectProjectId
  const handle = loadWalletIdentity()?.handle
  // The gate is effectful, not cosmetic: while the registration is unconfirmed, deriving and
  // publishing a deposit address for a name that may be lost must not happen at all.
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const gateway = getSipaDepositGateway()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const screener = useScreener()
  const { lastScreened, screen } = useAddressScreening(screener)

  const [deposit, setDeposit] = useState<DepositAddress>()
  const [amount, setAmount] = useState("")
  const [mint, setMint] = useState(isSandbox)
  const [phase, setPhase] = useState<"form" | "depositing" | "sent">("form")
  const [stage, setStage] = useState<DepositStage>()
  // Covers the gap between the click and the first gateway stage event (tuple fetch, epoch-day
  // read, key unlock), so a second click can't buy a second derivation.
  const [generating, setGenerating] = useState(false)
  const [publishing, setPublishing] = useState(false)
  // Fetched on connect; ceiling for the amount field while typing (skipped when minting).
  const l1Balance = useL1TokenBalance({
    account: l1.account,
    wrongChain: l1.wrongChain,
  })
  const { copied, copy } = useCopy()

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0
  const overspent = !mint && validAmount && !!l1Balance && amountExceedsBalance(amount, l1Balance)
  const fundsError = overspent
    ? `Not enough funds — your wallet holds ${l1Balance.display}`
    : undefined

  // Screen the depositing EOA on connect/switch — the relayer enforces the same policy at sweep
  // time, so a blocked sender's deposit would otherwise sit unswept with no surface saying why.
  useEffect(() => {
    void screen(l1.account ?? "")
  }, [l1.account, screen])
  const senderScreening =
    l1.account && lastScreened?.address === l1.account.toLowerCase() ? lastScreened : null
  const senderCleared = senderScreening?.status === "compliant"

  useEffect(() => {
    if (senderScreening?.status === "blocked") fireEvent("screening_blocked", { flow: "deposit" })
  }, [senderScreening?.status, senderScreening?.address])

  useEffect(() => {
    fireEvent("deposit_sheet_opened")
  }, [])

  // Always behind a click: every derivation costs an in-browser proof and one sponsored-broadcast
  // slot, and a first-ever publish batches the account-setup passkey assertion, which browsers only
  // honour inside a live user-activation window. `fresh` discards even an unpublished cached
  // derivation.
  const resolveAddress = useCallback(
    (fresh = false) => {
      if (!handle || !obsidionWallet || !contractService) return
      setGenerating(true)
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
      // last one forever.
      gateway
        .depositAddress(obsidionWallet, contractService, handle, { fresh, onStage })
        .then((next) => {
          fireEvent("address_resolve_succeeded", {
            duration_ms: elapsed(),
            cached: !sawResolving,
            fresh,
          })
          setGenerating(false)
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
          setGenerating(false)
          setStage(undefined)
        })
    },
    [gateway, handle, obsidionWallet, contractService],
  )

  if (claiming) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <ScreenNavBar title="Add funds" leadingIcon="back" onLeading={back} />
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
    if (!senderCleared || overspent) return
    setPhase("depositing")
    const elapsed = lapTimer()
    try {
      const res = await gateway.deposit(obsidionWallet, contractService, {
        target: deposit,
        amountDisplay: amount.trim(),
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
      setPhase("form")
      // Expected shortfall — amount-field gate should catch this; never the reportable modal.
      if (e instanceof InsufficientL1BalanceError) return
      fireEvent("action_failed", { action: "deposit:send", code: failureCode(e) })
      showReportableError(e, "deposit:send", { message: friendlyError(e) })
    }
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="Add funds"
        leadingIcon={phase === "sent" ? "close" : "back"}
        onLeading={back}
      />

      {phase === "depositing" && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "40px 0" }}>
          <Spinner size={20} />
          <span style={{ fontSize: 15 }}>
            {stage === "sending" && l1.kind === "walletconnect"
              ? "Confirm the transfer on your phone"
              : stage
              ? STAGE_LABEL[stage]
              : "Working…"}
          </span>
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

      {phase === "form" && (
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
            {l1.wcUri ? (
              <Card radius={20} padding={16}>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <div
                    aria-label="WalletConnect pairing QR code"
                    style={{ width: 240, height: 240, background: "#fff", borderRadius: 12 }}
                    dangerouslySetInnerHTML={{ __html: renderSVG(l1.wcUri) }}
                  />
                  <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                    Scan with your phone wallet
                  </span>
                  <div style={{ display: "flex", gap: 20, fontSize: 13 }}>
                    <span
                      role="button"
                      onClick={() => l1.wcUri && copy(l1.wcUri)}
                      style={{ color: "var(--accent-green, #6c9)", cursor: "pointer" }}
                    >
                      {copied ? "Copied" : "Copy link"}
                    </span>
                    <span
                      role="button"
                      onClick={l1.cancelMobile}
                      style={{ color: "var(--text-secondary)", cursor: "pointer" }}
                    >
                      Cancel
                    </span>
                  </div>
                </div>
              </Card>
            ) : !l1.account ? (
              <>
                <PrimaryGradientButton
                  title={l1.connecting ? "Connecting…" : "Connect wallet"}
                  isLoading={l1.connecting}
                  onClick={l1.connect}
                />
                {wcAvailable && (
                  <PrimaryGradientButton
                    title="Connect mobile wallet"
                    buttonStyle="dark"
                    isLoading={l1.connecting}
                    onClick={l1.connectMobile}
                  />
                )}
              </>
            ) : (
              <div style={{ display: "flex", alignItems: "stretch", gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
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
                      {/* EIP-2255 (add account) doesn't exist over WalletConnect — offer disconnect. */}
                      {l1.kind === "walletconnect" ? (
                        <span
                          role="button"
                          onClick={l1.disconnectMobile}
                          style={{
                            fontSize: 12,
                            color: "var(--accent-green, #6c9)",
                            cursor: "pointer",
                          }}
                        >
                          Disconnect
                        </span>
                      ) : (
                        <span
                          role="button"
                          onClick={l1.switchAccount}
                          style={{
                            fontSize: 12,
                            color: "var(--accent-green, #6c9)",
                            cursor: "pointer",
                          }}
                        >
                          Add account
                        </span>
                      )}
                    </div>
                  </GlassRowCard>
                </div>
                {/* Injected sessions auto-restore on load — keep mobile connect reachable. */}
                {wcAvailable && l1.kind === "injected" && (
                  <PrimaryGradientButton
                    title="Use phone"
                    buttonStyle="dark"
                    isLoading={l1.connecting}
                    onClick={l1.connectMobile}
                    style={{
                      width: "auto",
                      height: "auto",
                      minHeight: 48,
                      padding: "0 16px",
                      flexShrink: 0,
                      fontSize: 14,
                    }}
                  />
                )}
              </div>
            )}
            {l1.account && !senderCleared && (
              <div style={{ fontSize: 13 }}>
                {(!senderScreening || senderScreening.status === "screening") && (
                  <span style={{ color: "var(--text-secondary)" }}>Checking your wallet…</span>
                )}
                {senderScreening?.status === "blocked" && (
                  <span style={{ color: "var(--accent-red, #e66)" }}>
                    {senderScreening.reason?.message ??
                      "This wallet can't be used to deposit. Connect a different one."}
                  </span>
                )}
                {senderScreening?.status === "error" && (
                  <span style={{ color: "var(--text-secondary)" }}>
                    Couldn't verify your wallet.{" "}
                    <span
                      role="button"
                      onClick={() => void screen(l1.account ?? "")}
                      style={{ color: "var(--accent-green, #6c9)", cursor: "pointer" }}
                    >
                      Retry
                    </span>
                  </span>
                )}
              </div>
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
              error={fundsError}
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

          {/* The click IS the address request — generation runs an in-browser proof and buys a
              sponsored-broadcast slot, and a first-ever publish folds account setup and the
              sponsored fee subscription (with its passkey confirmation) into the same tx. */}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            {deposit ? (
              <PrimaryGradientButton
                title="Deposit"
                isDisabled={
                  !l1.account || l1.wrongChain || !validAmount || !senderCleared || overspent
                }
                onClick={runDeposit}
              />
            ) : (
              <PrimaryGradientButton
                title="Generate deposit address"
                isLoading={generating}
                onClick={() => resolveAddress()}
              />
            )}
            {generating && !deposit && (
              <div
                style={{
                  textAlign: "center",
                  marginTop: 12,
                  color: "var(--text-secondary)",
                  fontSize: 13,
                }}
              >
                {stage ? STAGE_LABEL[stage] : "Working…"}
              </div>
            )}
          </div>

          {deposit && (
            <div
              style={{
                borderTop: "1px solid var(--border, rgba(255,255,255,0.08))",
                paddingTop: 16,
              }}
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
                  onClick={() => !generating && !publishing && resolveAddress(true)}
                  style={{
                    fontSize: 12,
                    color: "var(--accent-green, #6c9)",
                    cursor: generating || publishing ? "default" : "pointer",
                    opacity: generating || publishing ? 0.5 : 1,
                  }}
                >
                  {generating || publishing ? "Generating…" : "Refresh address"}
                </span>
              </div>
              <GlassRowCard>
                <div
                  style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
                  onClick={() => copy(deposit.address)}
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
              <div style={{ color: "var(--text-secondary)", fontSize: 11, marginTop: 8 }}>
                {publishing
                  ? "Publishing to the network — safe to copy and share now; deposits are swept once it lands."
                  : `For ${deposit.name}. Single-use — regenerate for a fresh one, so senders never share an address.`}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
