import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { getAddress, isAddress } from "viem"
import {
  upsertSavedL1WalletContact,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useBalance,
  useContractServiceContext,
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
import { shortAddr, usd } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { PayWorking } from "../contacts/PayWorking"
import type { PayStage } from "../contacts/contactPay"
import { useBack, useProvingOutcome } from "../../ui/hooks"
import { submitSponsoredWithdrawal, type WithdrawStage } from "./withdrawGateway"

type Phase = "form" | "confirm" | "proving" | "success"

/** Unstyled wrapper so a GlassRowCard can act as a button without restyling it. */
const rowButtonStyle: React.CSSProperties = {
  all: "unset",
  cursor: "pointer",
  display: "block",
}

const STAGE_MAP: Record<WithdrawStage, PayStage> = {
  building: "resolving",
  proving: "proving",
  submitting: "submitting",
}

/**
 * Withdraw to L1: recipient + amount → confirm (sponsored, fee-free) → prove
 * the burn → hand off to the chain watcher. Finalization is oxide's relayer;
 * the Activity tab tracks the record to `done`.
 */
export function WithdrawScreen() {
  const navigate = useNavigate()
  const location = useLocation()
  const back = useBack("/")
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()
  // Connected-wallet quick pick — withdrawing back to the wallet you funded
  // from is the common case, and the injected provider already knows it.
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  // The desktop launcher's Chrome profile carries no wallet extension, so the quick pick has
  // nothing to read
  const bridgeMode = isDesktopL1SubmitActive()

  const [phase, setPhase] = useState<Phase>("form")
  const [failedOnce, setFailedOnce] = useState(false)
  // Prefill from contact-detail navigation; the form's own isAddress gate validates it.
  const prefill = (location.state ?? {}) as { recipient?: string; alias?: string }
  const [recipient, setRecipient] = useState(prefill.recipient ?? "")
  const [amount, setAmount] = useState("")
  const [stage, setStage] = useState<WithdrawStage>()
  const cancelled = useRef(false)

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  const overspent = assetsLoaded && parsed > (walletAsset?.balance ?? 0)
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  const validRecipient = isAddress(recipient)
  const shortRecipient = validRecipient ? shortAddr(recipient) : recipient

  // Screen the recipient once it parses as an address; typing and the quick-pick both land here.
  const {
    screener,
    verdict: screening,
    cleared: recipientCleared,
    rescreen,
  } = useScreenedAddress(validRecipient ? getAddress(recipient) : null, "withdraw", {
    debounceMs: 300,
  })

  useEffect(() => {
    fireEvent("withdraw_opened")
  }, [])
  useProvingOutcome(phase === "proving", "withdraw", stage)

  const submit = async () => {
    if (failedOnce) fireEvent("retry_clicked", { flow: "withdraw" })
    setPhase("proving")
    setStage(undefined)
    cancelled.current = false
    fireEvent("withdraw_confirmed")
    const elapsed = lapTimer()
    try {
      // The confirm CTA gates on `ready`, so the four context values are present here.
      await submitSponsoredWithdrawal(
        {
          wallet: obsidionWallet!,
          account: obsidionAccount!,
          tokenService: tokenService!,
          contractService: contractService!,
          screener,
        },
        getAddress(recipient),
        amount,
        (s) => {
          if (s === "proving" && cancelled.current) throw new Error("Cancelled")
          setStage(s)
        },
      )
      // The sponsored send resolves only after the L2 receipt, so submitted == L2 mined here;
      // duration spans confirm → mine (the prove-phase split rides tx_timing, flow "withdraw").
      fireEvent("withdraw_submitted", {
        duration_ms: elapsed(),
        amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
      })
      // Carry the contact's alias through only if the recipient wasn't edited; storage
      // normalizes empty/placeholder names.
      void upsertSavedL1WalletContact({
        address: getAddress(recipient),
        name:
          recipient.toLowerCase() === prefill.recipient?.toLowerCase() ? prefill.alias : undefined,
      })
      // Let the bar snap to 100% before the success screen replaces it.
      await new Promise((r) => setTimeout(r, 600))
      setPhase("success")
    } catch (e) {
      if (cancelled.current) {
        setPhase("confirm")
        return
      }
      fireEvent("action_failed", { action: "withdraw:submit", code: failureCode(e) })
      showReportableError(e, "withdraw:submit")
      setFailedOnce(true)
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
              <ScreeningNotice
                verdict={screening}
                checkingCopy="Checking address…"
                blockedFallback="This address can't receive withdrawals."
                errorCopy="Couldn't verify this address."
                onRetry={rescreen}
                style={{ marginTop: -8 }}
              />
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
              label={`Amount (balance ${walletBalance})`}
              placeholder="0.00"
              inputMode="decimal"
              value={amount}
              onChange={setAmount}
              onSubmit={() => validAmount && recipientCleared && !overspent && setPhase("confirm")}
              error={overspent ? `Not enough funds — your balance is $${walletBalance}` : undefined}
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
            <div style={{ fontSize: 40, fontWeight: 700 }}>{usd(parsed)}</div>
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
              Not enough funds — your balance is ${walletBalance}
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
        <div className="ww-modal ww-pay" style={{ margin: "32px auto 0" }}>
          <PayWorking
            stage={stage ? STAGE_MAP[stage] : "resolving"}
            onCancel={() => {
              cancelled.current = true
            }}
          />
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
              {usd(parsed)} is on its way to {shortRecipient}. Funds arrive on Ethereum once the
              network finalizes — track it in Activity.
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
