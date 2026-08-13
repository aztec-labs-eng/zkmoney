import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { getAddress, isAddress } from "viem"
import {
  useAccountContext,
  useAddressScreening,
  useAssetContext,
  useAztecContext,
  useBalance,
  useContractServiceContext,
  useScreener,
} from "@obsidion/front-core"
import {
  AmountChipRow,
  Card,
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  TextField,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { useL1Wallet } from "../deposit/l1Wallet"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { getConfig } from "../../config/env"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { StageProgress } from "../../ui/StageProgress"
import { useBack } from "../../ui/hooks"
import { submitSponsoredWithdrawal, type WithdrawStage } from "./withdrawGateway"

type Phase = "form" | "confirm" | "proving" | "success"

/** Unstyled wrapper so a GlassRowCard can act as a button without restyling it. */
const rowButtonStyle: React.CSSProperties = {
  all: "unset",
  cursor: "pointer",
  display: "block",
}

const STAGES: { key: WithdrawStage; label: string }[] = [
  { key: "building", label: "Preparing the withdrawal" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting the L2 burn" },
]

/**
 * Withdraw to L1: recipient + amount → confirm (sponsored, fee-free) → prove
 * the burn → hand off to the chain watcher. Finalization is oxide's relayer;
 * the Activity tab tracks the record to `done`.
 */
export function WithdrawScreen() {
  const navigate = useNavigate()
  const back = useBack("/")
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { boldAsset, boldBalance, assetsLoaded } = useBalance()
  // Connected-wallet quick pick — withdrawing back to the wallet you funded
  // from is the common case, and the injected provider already knows it.
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  // The desktop launcher's Chrome profile carries no wallet extension, so the quick pick has
  // nothing to read
  const bridgeMode = isDesktopL1SubmitActive()

  const [phase, setPhase] = useState<Phase>("form")
  const [recipient, setRecipient] = useState("")
  const [amount, setAmount] = useState("")
  const [stage, setStage] = useState<WithdrawStage>()

  const screener = useScreener()
  const { lastScreened, screen } = useAddressScreening(screener)

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  const overspent = assetsLoaded && parsed > (boldAsset?.balance ?? 0)
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  const validRecipient = isAddress(recipient)
  const shortRecipient = validRecipient
    ? `${recipient.slice(0, 6)}…${recipient.slice(-4)}`
    : recipient

  // Screen the recipient once it parses as an address; typing and the quick-pick both land here.
  useEffect(() => {
    if (!validRecipient) {
      void screen("")
      return
    }
    const timer = setTimeout(() => void screen(getAddress(recipient)), 300)
    return () => clearTimeout(timer)
  }, [recipient, validRecipient, screen])

  // The verdict for the CURRENT field value (a stale one must never clear a new address).
  const screening =
    validRecipient && lastScreened?.address === recipient.toLowerCase() ? lastScreened : null
  const recipientCleared = screening?.status === "compliant"

  useEffect(() => {
    // Never the address (withdrawFunnel rule) — only that a verdict blocked the flow.
    if (screening?.status === "blocked") fireEvent("screening_blocked", { flow: "withdraw" })
  }, [screening?.status, screening?.address])

  useEffect(() => {
    fireEvent("withdraw_opened")
  }, [])

  const submit = async () => {
    setPhase("proving")
    setStage(undefined)
    fireEvent("withdraw_confirmed")
    const elapsed = lapTimer()
    try {
      if (!obsidionWallet || !obsidionAccount || !tokenService || !contractService) {
        throw new Error("Wallet not ready — try again in a moment")
      }
      await submitSponsoredWithdrawal(
        {
          wallet: obsidionWallet,
          account: obsidionAccount,
          tokenService,
          contractService,
          screener,
        },
        getAddress(recipient),
        amount,
        setStage,
      )
      // The sponsored send resolves only after the L2 receipt, so submitted == L2 mined here;
      // duration spans confirm → mine (the prove-phase split rides tx_timing, flow "withdraw").
      fireEvent("withdraw_submitted", {
        duration_ms: elapsed(),
        amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
      })
      setPhase("success")
    } catch (e) {
      fireEvent("action_failed", { action: "withdraw:submit", code: failureCode(e) })
      showReportableError(e, "withdraw:submit")
      setPhase("confirm")
    }
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="Withdraw to Ethereum"
        leadingIcon={phase === "success" ? "close" : "back"}
        onLeading={() => {
          if (phase === "form" || phase === "success") back()
          else if (phase === "confirm") setPhase("form")
        }}
      />

      {phase === "form" && (
        <>
          <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
            <TextField
              label="Ethereum address"
              placeholder="0x…"
              autoFocus
              value={recipient}
              onChange={setRecipient}
            />
            {validRecipient && !recipientCleared && (
              <div style={{ fontSize: 13, marginTop: -8 }}>
                {(!screening || screening.status === "screening") && (
                  <span style={{ color: "var(--text-secondary)" }}>Checking address…</span>
                )}
                {screening?.status === "blocked" && (
                  <span style={{ color: "var(--accent-red, #e66)" }}>
                    {screening.reason?.message ?? "This address can't receive withdrawals."}
                  </span>
                )}
                {screening?.status === "error" && (
                  <span style={{ color: "var(--text-secondary)" }}>
                    Couldn't verify this address.{" "}
                    <span
                      role="button"
                      onClick={() => void screen(getAddress(recipient))}
                      style={{ color: "var(--accent-green, #6c9)", cursor: "pointer" }}
                    >
                      Retry
                    </span>
                  </span>
                )}
              </div>
            )}
            {!l1.account && !bridgeMode && (
              <button type="button" style={rowButtonStyle} onClick={() => void l1.connect()}>
                <GlassRowCard>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Icon name="wallet" size={18} color="var(--text-secondary)" />
                    <span style={{ fontSize: 13 }}>
                      {l1.connecting ? "Connecting…" : "Use my connected wallet"}
                    </span>
                  </div>
                </GlassRowCard>
              </button>
            )}
            {l1.account && recipient.toLowerCase() !== l1.account.toLowerCase() && (
              <button
                type="button"
                style={rowButtonStyle}
                onClick={() => setRecipient(l1.account!)}
              >
                <GlassRowCard>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <Icon name="wallet" size={18} color="var(--text-secondary)" />
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        fontSize: 13,
                      }}
                    >
                      {l1.account}
                    </span>
                  </div>
                </GlassRowCard>
              </button>
            )}
            <TextField
              label={`Amount (balance ${boldBalance})`}
              placeholder="0.00"
              inputMode="decimal"
              value={amount}
              onChange={setAmount}
              onSubmit={() => validAmount && recipientCleared && !overspent && setPhase("confirm")}
              error={overspent ? `Not enough funds — your balance is $${boldBalance}` : undefined}
            />
            <AmountChipRow
              values={[5, 10, 25, 50]}
              selectedValue={validAmount ? parsed : undefined}
              onSelect={(v) => setAmount(String(v))}
            />
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title="Continue"
              isDisabled={!validAmount || !recipientCleared || overspent}
              onClick={() => setPhase("confirm")}
            />
          </div>
        </>
      )}

      {phase === "confirm" && (
        <>
          <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
              Withdraw to Ethereum
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>${parsed.toFixed(2)}</div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow label="To" value={shortRecipient} />
            <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
            <ConfirmationSheetDetailRow label="Network fee" value="Free — sponsored" />
            <ConfirmationSheetDetailRow label="Arrival" value="~1 hour after proving" />
          </Card>
          {/* Reachable when the balance lands after Continue — the CTA is dead without this. */}
          {overspent && (
            <div style={{ color: "var(--accent-pink)", fontSize: 13, marginTop: 12 }}>
              Not enough funds — your balance is ${boldBalance}
            </div>
          )}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={ready ? "Withdraw" : "Connecting…"}
              isDisabled={!ready || overspent}
              onClick={submit}
            />
          </div>
        </>
      )}

      {phase === "proving" && (
        <div style={{ marginTop: 32 }}>
          <StageProgress stages={STAGES} activeKey={stage} />
        </div>
      )}

      {phase === "success" && (
        <>
          <div style={{ textAlign: "center", padding: "40px 0 24px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 26, fontWeight: 700, margin: "16px 0 4px" }}>
              Withdrawal submitted
            </h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              ${parsed.toFixed(2)} is on its way to {shortRecipient}. Funds arrive on Ethereum once
              the network finalizes — track it in Activity.
            </div>
          </div>
          <div
            style={{
              marginTop: "auto",
              padding: "24px 0",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <PrimaryGradientButton title="View in Activity" onClick={() => navigate("/activity")} />
            <PrimaryGradientButton title="Done" buttonStyle="dark" onClick={() => navigate("/")} />
          </div>
        </>
      )}
    </div>
  )
}
