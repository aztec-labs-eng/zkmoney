import { useCallback, useEffect, useRef, useState } from "react"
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
import { chargedAmount } from "../deposit/DepositFromWalletModal"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { amountError, parseAmount, shortAddr, usd, usdFigure } from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { openNotificationsPanel } from "../../ui/NotificationsPanel"
import { PayWorking, type PayWorkingBeat } from "../contacts/PayWorking"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { submitSponsoredWithdrawal, type WithdrawStage } from "./withdrawGateway"
import { getConfig } from "../../config/env"
import { useSwapMinimumAtomic, useWithdrawalQuote, WithdrawalEstimate } from "./withdrawQuote"
import { withdrawalReceiveAsset, type WithdrawalReceiveAsset } from "./withdrawAssets"
import ethIcon from "../../assets/deposit/ethereum.webp"

export const WITHDRAW_TIP_DISPLAY = formatUnits(WITHDRAW_PROCESSOR_TIP, DEFAULT_DECIMALS)

const bigIntMax = (a: bigint, b: bigint) => (a > b ? a : b)

/**
 * Amount entry → confirmation → sponsored L2 burn to the given L1 recipient.
 *
 * The passkey ceremony is the last beat needing the user: the modal holds them through the prepare
 * and sign beats, then closes and pops the notification panel, where the withdrawal record's own
 * live row (minted by `BridgeNotificationProducer` off its phase) carries the proof. Cancel is only
 * honoured before the burn starts; past that the passkey sheet's own dismiss is the way out, and it
 * fails the withdrawal pre-mine. `onDone` — and with it the tracking sheet the screen opens — is
 * therefore only reached by a burn that mines before the hand-off.
 */
export function WithdrawToWalletModal({
  recipient,
  walletName,
  receiveAsset,
  onClose,
  onDone,
}: {
  recipient: Address
  /** User label for the destination; saved with the contact on success. */
  walletName?: string
  /** Output choice: DAI burns straight to the recipient; anything else routes through oxide's
   *  swap escrow (see `submitSponsoredWithdrawal`). */
  receiveAsset: WithdrawalReceiveAsset
  onClose: () => void
  onDone: (record: WithdrawalRecord) => void
}) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()
  const { screener, verdict, cleared, rescreen } = useScreenedAddress(recipient, "withdraw")

  const [phase, setPhase] = useState<"amount" | "confirm" | "working">("amount")
  const [stage, setStage] = useState<WithdrawStage>("building")
  const [beat, setBeat] = useState<PayWorkingBeat>("preparing")
  const [amount, setAmount] = useState("")
  const [failedOnce, setFailedOnce] = useState(false)
  const cancelled = useRef(false)
  const handedOff = useRef(false)

  useProvingOutcome(phase === "working", "withdraw", stage)

  // Also the fallback exit for a burn that never signs (an already-authorized session), so the
  // modal can never sit on a spinner nothing will clear.
  const handOff = useCallback(() => {
    if (handedOff.current) return
    handedOff.current = true
    openNotificationsPanel()
    onClose()
  }, [onClose])

  useEffect(() => {
    if (phase !== "working") return
    const onSigning = () => setBeat("signing")
    const onSigned = (e: { failed?: boolean }) => !e.failed && handOff()
    provingProgress.on("signing-start", onSigning)
    provingProgress.on("signing-end", onSigned)
    return () => {
      provingProgress.off("signing-start", onSigning)
      provingProgress.off("signing-end", onSigned)
    }
  }, [phase, handOff])

  const symbol = walletAsset?.symbol ?? "zkUSD"
  const parsed = parseAmount(amount)
  // A swap route must also leave the escrow something to swap once the tips and the portal's FPC cut
  // come out, or the plan throws at submit. That floor is per-deployment, so it comes off the
  // manifest; the flat $1 stays the direct route's own minimum.
  const swapMinimumAtomic = useSwapMinimumAtomic(receiveAsset)
  const minimum = Math.max(1, Number(formatUnits(swapMinimumAtomic, DEFAULT_DECIMALS)))
  // The typed amount is what lands; the burn is that plus the tip the portal pays the finalizer.
  // `charged` is the decimal-safe parse, so it is undefined for anything the burn would reject —
  // and it gates the exact-units comparison below, which would otherwise throw on bad input.
  const charged = chargedAmount(amount, WITHDRAW_TIP_DISPLAY, DEFAULT_DECIMALS)
  const valid =
    charged !== undefined && parsed >= 1 && parseUnits(amount, DEFAULT_DECIMALS) > swapMinimumAtomic
  const quote = useWithdrawalQuote({
    receiveAsset,
    // The burn is `charged`, and the quote nets the processor tip off its own input — so quoting
    // the typed amount would subtract that tip a second time and under-state every estimate.
    amountDisplay: charged ?? amount,
    amountInDecimals: walletAsset?.decimals ?? DEFAULT_DECIMALS,
    enabled: valid,
    network: getConfig().network,
  })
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
  const receiveOption = withdrawalReceiveAsset(receiveAsset)

  const run = async () => {
    if (!valid) return
    if (failedOnce) fireEvent("retry_clicked", { flow: "withdraw" })
    setPhase("working")
    setStage("building")
    setBeat("preparing")
    cancelled.current = false
    handedOff.current = false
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
        receiveAsset,
        // Only a real swap quote is worth persisting — the direct route's "quote" is the input.
        !receiveOption.direct && quote.status === "ready"
          ? { amountOut: quote.amountOut, decimals: quote.decimals }
          : undefined,
      )
      // The sponsored send resolves only after the L2 receipt, so submitted == L2 mined here;
      // duration spans confirm → mine (the prove-phase split rides tx_timing, flow "withdraw").
      fireEvent("withdraw_submitted", {
        duration_ms: elapsed(),
        amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
      })
      void upsertSavedL1WalletContact({ address: recipient, name: walletName })
      if (handedOff.current) return
      onDone(record)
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
    if (phase !== "working") onClose()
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
        <span>Receive as</span>
        <b>
          <img src={receiveOption.icon} alt="" width={16} height={16} />
          {receiveOption.symbol}
        </b>
      </div>
      <WithdrawalEstimate receiveAsset={receiveAsset} state={quote} />
      {receiveOption.direct && (
        <div className="ww-deposit__fact">
          <span>You receive</span>
          <b>{valid ? usd(parsed) : "$--"}</b>
        </div>
      )}
      {/* The swap floor IS the all-in fee (processor tip + FPC cut + relayer tip), so the swap
          route shows it whole; only the processor tip is added on top of the typed amount, the
          rest comes out of it before the swap. */}
      <div className="ww-deposit__fact">
        <span>Fee</span>
        <b>
          {receiveOption.direct
            ? `+${usdFigure(WITHDRAW_TIP_DISPLAY)}`
            : swapMinimumAtomic > 0n
            ? usdFigure(formatUnits(swapMinimumAtomic, DEFAULT_DECIMALS))
            : "$--"}
        </b>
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
        {phase !== "working" && (
          <>
            <div className="ww-deposit-warning__close">
              <TopNavIconButton icon="x" ariaLabel="Close" onClick={dismiss} />
            </div>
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
              {amountError(amount) && <span className="ww-pay__error">{amountError(amount)}</span>}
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
            beat={beat}
            onCancel={
              stage === "building"
                ? () => {
                    cancelled.current = true
                  }
                : undefined
            }
          />
        )}
      </div>
    </div>
  )
}
