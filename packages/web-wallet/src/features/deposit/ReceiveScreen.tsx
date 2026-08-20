import { useCallback, useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useAztecContext, useContractServiceContext } from "@obsidion/front-core"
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
import { getConfig, l1ChainFor } from "../../config/env"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { useBack, useCopy } from "../../ui/hooks"
import { shortAddr } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useRegistrationEscalated, useTagPresentationPending } from "../onboarding/webRegistration"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { getSipaDepositGateway, type DepositAddress, type DepositStage } from "./sipaGateway"
import type { DepositTokenOption } from "./depositTokens"
import { useL1Wallet } from "./l1Wallet"
import { amountExceedsBalance, InsufficientL1BalanceError } from "./l1DepositTokenBalance"
import { useL1TokenBalance } from "./useL1TokenBalance"

const STAGE_LABEL: Record<DepositStage, string> = {
  resolving: "Deriving your deposit address",
  broadcasting: "Publishing it to the network",
  connecting: "Connecting your wallet",
  minting: "Minting test tokens",
  sending: "Sending from your wallet",
  "awaiting-browser": "Approve the transfer in your browser",
  confirming: "Waiting for L1 confirmation",
  done: "Done",
}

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
  const handle = loadWalletIdentity()?.handle
  // The gate is effectful, not cosmetic: while the registration is unconfirmed, deriving and
  // publishing a deposit address for a name that may be lost must not happen at all.
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const gateway = getSipaDepositGateway()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  // Desktop launcher: the dedicated Chrome profile has no wallet extensions, so
  // the transfer is approved on a helper page in the user's default browser.
  const bridgeMode = isDesktopL1SubmitActive()

  const [deposit, setDeposit] = useState<DepositAddress>()
  const [amount, setAmount] = useState("")
  const [mint, setMint] = useState(isSandbox && !bridgeMode)
  const [phase, setPhase] = useState<"form" | "depositing" | "sent">("form")
  const [stage, setStage] = useState<DepositStage>()
  // Bridge mode: where the approval page was opened, shown as orientation and
  // as the copyable fallback if the default browser didn't open it.
  const [submitUrl, setSubmitUrl] = useState<string>()
  // Covers the gap between the click and the first gateway stage event (tuple fetch, epoch-day
  // read, key unlock), so a second click can't buy a second derivation.
  const [generating, setGenerating] = useState(false)
  const [publishing, setPublishing] = useState(false)
  // What the pool accepts here: the manifest token everywhere, plus USDC/USDT on mainnet.
  const [tokenOptions, setTokenOptions] = useState<DepositTokenOption[]>([])
  const [tokenChoice, setTokenChoice] = useState<DepositTokenOption>()
  useEffect(() => {
    let live = true
    gateway
      .depositTokenOptions()
      .then((options) => {
        if (!live) return
        setTokenOptions(options)
        setTokenChoice((current) => current ?? options[0])
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [gateway])
  // Fetched on connect; ceiling for the amount field while typing (skipped when minting).
  const l1Balance = useL1TokenBalance({
    account: l1.account,
    wrongChain: l1.wrongChain,
    token: tokenChoice?.address,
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
  const {
    verdict: senderScreening,
    cleared: senderCleared,
    rescreen,
  } = useScreenedAddress(l1.account, "deposit")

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
      // Funnel timing: `elapsed` spans start → address; `stageLap` measures each gateway stage. A
      // cached republish never fires "resolving", so `cached` is the pre-warm hit signal.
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
    if (!handle || !validAmount || !deposit) return
    if (!bridgeMode && (!senderCleared || overspent)) return
    setPhase("depositing")
    setSubmitUrl(undefined)
    const elapsed = lapTimer()
    try {
      const res = await gateway.deposit({
        target: deposit,
        amountDisplay: amount.trim(),
        from: l1.account ?? undefined,
        mint,
        token: tokenChoice?.address,
        onStage: setStage,
        onBrowserSubmit: setSubmitUrl,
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
        <div style={{ padding: "40px 0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Spinner size={20} />
            <span style={{ fontSize: 15 }}>{stage ? STAGE_LABEL[stage] : "Working…"}</span>
          </div>
          {stage === "awaiting-browser" && submitUrl && (
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: 13,
                lineHeight: 1.5,
                margin: "12px 0 0 32px",
              }}
            >
              A page opened in your regular browser at{" "}
              <span style={{ fontFamily: "monospace" }}>{submitUrl}</span>
              {" — "}
              <span
                role="button"
                onClick={() => copy(submitUrl)}
                style={{ color: "var(--accent-green, #6c9)", cursor: "pointer" }}
              >
                {copied ? "copied" : "copy link"}
              </span>{" "}
              and open it there yourself if nothing appeared.
            </p>
          )}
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
              {bridgeMode
                ? "You'll approve the transfer in your regular browser, where your L1 wallet is installed — it lands in your private balance automatically."
                : "Connect an L1 wallet and send the deposit token — it lands in your private balance automatically, no gas or setup for you as the recipient."}
            </p>
          </div>

          <div style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 12 }}>
            {bridgeMode ? null : !l1.account ? (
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
                          {shortAddr(a)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span style={{ flex: 1, fontSize: 13, fontFamily: "monospace" }}>
                      {shortAddr(l1.account)}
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
            {l1.account && !senderCleared && (
              <ScreeningNotice
                verdict={senderScreening}
                checkingCopy="Checking your wallet…"
                blockedFallback="This wallet can't be used to deposit. Connect a different one."
                errorCopy="Couldn't verify your wallet."
                onRetry={rescreen}
              />
            )}
            {l1.account && l1.wrongChain && !bridgeMode && (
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
            <GlassRowCard>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
                >
                  <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>Token</span>
                  {tokenOptions.length > 1 ? (
                    // Mainnet: the pool also takes USDC/USDT (swapped into DAI on sweep).
                    <select
                      value={tokenChoice?.address ?? ""}
                      onChange={(e) =>
                        setTokenChoice(tokenOptions.find((t) => t.address === e.target.value))
                      }
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        background: "transparent",
                        color: "inherit",
                        border: "none",
                        outline: "none",
                        textAlign: "right",
                        cursor: "pointer",
                      }}
                    >
                      {tokenOptions.map((t) => (
                        <option key={t.address} value={t.address} style={{ color: "#000" }}>
                          {t.symbol}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span style={{ fontSize: 13, fontWeight: 600 }}>
                      {tokenChoice?.symbol ?? "…"}
                    </span>
                  )}
                </div>
                <div
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
                >
                  <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>Network</span>
                  <span style={{ fontSize: 13 }}>{l1ChainFor(config.l1ChainId).name} (ERC20)</span>
                </div>
              </div>
            </GlassRowCard>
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

            {isSandbox && !bridgeMode && (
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
                  bridgeMode
                    ? !validAmount
                    : !l1.account || l1.wrongChain || !validAmount || !senderCleared || overspent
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
