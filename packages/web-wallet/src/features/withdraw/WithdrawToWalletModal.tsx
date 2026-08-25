import { useEffect, useRef, useState } from "react"
import { formatUnits, parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import {
  upsertSavedL1WalletContact,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useBalance,
  useContractServiceContext,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { PayWorking } from "../contacts/PayWorking"
import { chargedAmount } from "../deposit/DepositFromWalletModal"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { shortAddr, usd, usdFigure } from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { submitSponsoredWithdrawal, type WithdrawStage } from "./withdrawGateway"
import ethIcon from "../../assets/deposit/ethereum.webp"

export const WITHDRAW_TIP_DISPLAY = formatUnits(WITHDRAW_PROCESSOR_TIP, DEFAULT_DECIMALS)

const bigIntMax = (a: bigint, b: bigint) => (a > b ? a : b)

/**
 * Amount entry → confirmation → sponsored L2 burn to the given L1 recipient. Cancel is only
 * honoured before the burn starts (the gateway resolves only after the L2 receipt), so the proving
 * view has no dismiss past that point.
 *
 * The passkey ceremony is the last beat needing the user: once it ends the modal shows a brief
 * hand-off card and closes, and the withdrawal record's own notification row (minted by
 * `BridgeNotificationProducer` off its phase) carries the rest. `onDone` — and with it the tracking
 * sheet the screen opens — is therefore only reached by a burn that mines before that hand-off.
 */
export function WithdrawToWalletModal({
  recipient,
  walletName,
  onClose,
  onDone,
}: {
  recipient: Address
  /** User label for the destination; saved with the contact on success. */
  walletName?: string
  onClose: () => void
  onDone: (record: WithdrawalRecord) => void
}) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()
  const { screener, verdict, cleared, rescreen } = useScreenedAddress(recipient, "withdraw")

  const [phase, setPhase] = useState<"amount" | "confirm" | "working" | "handed-off">("amount")
  const [stage, setStage] = useState<WithdrawStage>("building")
  const [amount, setAmount] = useState("")
  const [failedOnce, setFailedOnce] = useState(false)
  const cancelled = useRef(false)
  const handedOff = useRef(false)

  useProvingOutcome(phase === "working", "withdraw", stage)

  useEffect(() => {
    if (phase !== "working") return
    const onSigned = () => {
      handedOff.current = true
      setPhase("handed-off")
    }
    provingProgress.on("signing-end", onSigned)
    return () => void provingProgress.off("signing-end", onSigned)
  }, [phase])

  // Close on the hand-off beat; the notification row takes over from here.
  useEffect(() => {
    if (phase !== "handed-off") return
    const timer = setTimeout(onClose, 1500)
    return () => clearTimeout(timer)
  }, [phase, onClose])

  const symbol = walletAsset?.symbol ?? "zkUSD"
  const parsed = Number.parseFloat(amount)
  const minimum = 1
  // The typed amount is what lands; the burn is that plus the tip the portal pays the finalizer.
  // `charged` is the decimal-safe parse, so it is undefined for anything the burn would reject.
  const charged = chargedAmount(amount, WITHDRAW_TIP_DISPLAY, DEFAULT_DECIMALS)
  const valid = charged !== undefined && parsed >= minimum
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  const overspent =
    assetsLoaded &&
    valid &&
    parseUnits(charged, DEFAULT_DECIMALS) > (walletAsset?.balanceAtomic ?? 0n)
  const maxAmount = walletAsset
    ? formatUnits(
        bigIntMax(walletAsset.balanceAtomic - WITHDRAW_PROCESSOR_TIP, 0n),
        DEFAULT_DECIMALS,
      )
    : "0"
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  const destination = walletName ? `${walletName} · ${shortAddr(recipient)}` : shortAddr(recipient)

  const run = async () => {
    if (!valid) return
    if (failedOnce) fireEvent("retry_clicked", { flow: "withdraw" })
    setPhase("working")
    setStage("building")
    cancelled.current = false
    fireEvent("withdraw_confirmed")
    const elapsed = lapTimer()
    try {
      // The confirm CTA gates on `ready`, so the four context values are present here.
      const record = await submitSponsoredWithdrawal(
        {
          wallet: obsidionWallet!,
          account: obsidionAccount!,
          tokenService: tokenService!,
          contractService: contractService!,
          screener,
        },
        recipient,
        charged,
        (s) => {
          if (s === "proving" && cancelled.current) throw new Error("Cancelled")
          setStage(s)
        },
        walletName,
      )
      // The sponsored send resolves only after the L2 receipt, so submitted == L2 mined here;
      // duration spans confirm → mine (the prove-phase split rides tx_timing, flow "withdraw").
      fireEvent("withdraw_submitted", {
        duration_ms: elapsed(),
        amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
      })
      void upsertSavedL1WalletContact({ address: recipient, name: walletName })
      if (!handedOff.current) onDone(record)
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

  // No dismissing mid-burn: the record is already seeded and the proof cannot be abandoned safely.
  const dismiss = () => {
    if (phase === "amount" || phase === "confirm") onClose()
  }

  const breakdown = (
    <div className="ww-deposit__facts">
      {phase === "confirm" && (
        <>
          <div className="ww-deposit__fact">
            <span>To</span>
            <b>{destination}</b>
          </div>
          <div className="ww-deposit__fact">
            <span>Token</span>
            <b>{symbol}</b>
          </div>
          <div className="ww-deposit__fact">
            <span>Network</span>
            <b>
              <img src={ethIcon} alt="" width={16} height={16} />
              Ethereum (ERC20)
            </b>
          </div>
        </>
      )}
      <div className="ww-deposit__fact">
        <span>You receive</span>
        <b>{valid ? usd(parsed) : "$--"}</b>
      </div>
      <div className="ww-deposit__fact">
        <span>Fee</span>
        <b>+{usdFigure(WITHDRAW_TIP_DISPLAY)}</b>
      </div>
      <hr className="ww-divider" />
      <div className="ww-deposit__fact">
        <span>Total</span>
        <b>{charged ? usdFigure(charged) : "$--"}</b>
      </div>
    </div>
  )

  return (
    <div className="ww-modal-overlay" onClick={dismiss}>
      <div className="ww-modal ww-deposit-warning ww-fund" onClick={(e) => e.stopPropagation()}>
        {(phase === "amount" || phase === "confirm") && (
          <div className="ww-deposit-warning__close">
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={dismiss} />
          </div>
        )}
        {(phase === "amount" || phase === "confirm") && (
          <>
            <span className="ww-deposit__connect-icon">
              <Icon name="tray-withdraw" size={24} color="#fff" />
            </span>
            <div>
              <GradientText size={24} weight={700}>
                Withdraw
              </GradientText>
              <div className="ww-fund__addr">{destination}</div>
            </div>
          </>
        )}

        {phase === "amount" && (
          <>
            <div className="ww-fund__fields">
              <span className="ww-fund__label ww-withdraw__amount-label">
                Amount
                <span>
                  Available: <b>${walletBalance}</b>
                </span>
              </span>
              <label className="ww-deposit__input ww-fund__amount">
                <span>
                  <input
                    inputMode="decimal"
                    autoFocus
                    placeholder={`Minimum ${usdFigure(String(minimum))}`}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <small>${valid ? parsed : 0}</small>
                </span>
                <span className="ww-withdraw__amount-side">
                  <button
                    type="button"
                    className="zkm-btn-reset ww-withdraw__paste"
                    onClick={() => walletAsset && setAmount(maxAmount)}
                  >
                    MAX
                  </button>
                  <span className="ww-deposit__pill">{symbol}</span>
                </span>
              </label>
              {overspent && <span className="ww-pay__error">Balance not enough</span>}
              {breakdown}
              {!cleared && (
                <ScreeningNotice
                  verdict={verdict}
                  checkingCopy="Checking address…"
                  blockedFallback="This address can't receive withdrawals."
                  errorCopy="Couldn't verify this address."
                  onRetry={rescreen}
                />
              )}
            </div>
            <PrimaryGradientButton
              title="Withdraw money"
              isDisabled={!valid || overspent || !cleared}
              onClick={() => setPhase("confirm")}
              style={{ width: "100%", height: 48 }}
            />
          </>
        )}

        {phase === "confirm" && (
          <>
            <div className="ww-fund__fields">
              {breakdown}
              {/* Reachable when the balance lands after continue — the CTA is dead without this. */}
              {overspent && <span className="ww-pay__error">Balance not enough</span>}
            </div>
            <PrimaryGradientButton
              title={ready ? "Confirm Withdrawal" : "Connecting…"}
              isDisabled={!ready || !valid || overspent}
              onClick={run}
              style={{ width: "100%", height: 48 }}
            />
          </>
        )}

        {phase === "working" && (
          <PayWorking
            stage={stage === "building" ? "resolving" : stage}
            onCancel={() => {
              cancelled.current = true
            }}
          />
        )}

        {phase === "handed-off" && (
          <div className="ww-pay__working">
            <Icon name="check" size={36} color="var(--accent-green)" strokeWidth={2.5} />
            <span className="ww-pay__title">Withdrawing now</span>
            <span className="ww-pay__stage">Track it from your notifications</span>
          </div>
        )}
      </div>
    </div>
  )
}
