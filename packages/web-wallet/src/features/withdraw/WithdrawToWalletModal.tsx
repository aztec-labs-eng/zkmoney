import { Modal } from "../../ui/Modal"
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
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { chargedAmount } from "../deposit/DepositFromWalletModal"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import {
  amountError,
  decimalInput,
  floorToCents,
  parseAmount,
  shortAddr,
  usd,
  usdFigure,
} from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { useUserFlowActive } from "../provingGate"
import { openNotificationsPanel } from "../../ui/NotificationsPanel"
import { PayWorking, type PayWorkingBeat } from "../contacts/PayWorking"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { submitSponsoredWithdrawal, type WithdrawStage } from "./withdrawGateway"
import { getConfig } from "../../config/env"
import {
  swapFloorAtomic,
  SwapFeeNote,
  useSwapSimulation,
  WithdrawalEstimate,
  withdrawalFeeDisplay,
  WITHDRAW_TIP_DISPLAY,
} from "./withdrawQuote"
import { withdrawalReceiveAsset, type WithdrawalReceiveAsset } from "./withdrawAssets"
import ethIcon from "../../assets/deposit/ethereum.webp"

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

  const outcome = useProvingOutcome("withdraw")

  // Also the fallback exit for a burn that never signs (an already-authorized session), so the
  // modal can never sit on a spinner nothing will clear.
  const handOff = useCallback(() => {
    if (handedOff.current) return
    handedOff.current = true
    outcome.finish()
    openNotificationsPanel()
    onClose()
  }, [onClose, outcome])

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
  const receiveOption = withdrawalReceiveAsset(receiveAsset)
  // The typed amount is what lands; the burn is that plus the tip the portal pays the finalizer.
  // `charged` is the decimal-safe parse, so it is undefined for anything the burn would reject —
  // and it gates the exact-units comparison below, which would otherwise throw on bad input.
  const charged = chargedAmount(amount, WITHDRAW_TIP_DISPLAY, DEFAULT_DECIMALS)
  // The burn is `charged`, and the simulation nets the processor tip off its own input — so
  // simulating the typed amount would subtract that tip a second time and under-state every estimate.
  const chargedAtomic = charged !== undefined ? parseUnits(charged, DEFAULT_DECIMALS) : undefined
  const quote = useSwapSimulation({
    receiveAsset,
    amountAtomic: chargedAtomic,
    recipient,
    network: getConfig().network,
  })
  // A swap route must also leave the escrow something to swap once the tips and the portal's FPC cut
  // come out, or the plan throws at submit. That floor is priced live, off the relayer's simulated
  // gas; the flat $1 stays the direct route's own minimum. A swap the simulation cannot price has no
  // tip to commit to, so it never validates.
  const swapMinimumAtomic = swapFloorAtomic(quote)
  const minimum = Math.max(1, Number(formatUnits(swapMinimumAtomic, DEFAULT_DECIMALS)))
  const swapPriced = receiveOption.direct || quote.fee !== undefined
  const valid =
    charged !== undefined &&
    parsed >= 1 &&
    parseUnits(amount, DEFAULT_DECIMALS) > swapMinimumAtomic &&
    swapPriced
  // The tip the burn commits to is the one on screen: a swap confirms only off a settled simulation.
  const swapCommit =
    !receiveOption.direct && quote.status === "ready" && quote.fee && quote.estimate
      ? { relayerTip: quote.fee.relayerTip, ...quote.estimate }
      : undefined
  const confirmable = receiveOption.direct || swapCommit !== undefined
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  const overspent =
    assetsLoaded &&
    valid &&
    parseUnits(charged, DEFAULT_DECIMALS) > (walletAsset?.balanceAtomic ?? 0n)
  const maxAmount = walletAsset
    ? floorToCents(bigIntMax(walletAsset.balanceAtomic - WITHDRAW_PROCESSOR_TIP, 0n), DEFAULT_DECIMALS)
    : "0"
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  const busy = useUserFlowActive()
  const destination = walletName ? `${walletName} · ${shortAddr(recipient)}` : shortAddr(recipient)
  const feeDisplay = withdrawalFeeDisplay(receiveAsset, quote)

  const run = async () => {
    if (!valid) return
    if (failedOnce) fireEvent("retry_clicked", { flow: "withdraw" })
    outcome.start("building")
    setPhase("working")
    setStage("building")
    setBeat("preparing")
    const cancellation = new Error("Cancelled")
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
          if (s === "proving" && cancelled.current) throw cancellation
          outcome.updateStage(s)
          setStage(s)
        },
        walletName,
        receiveAsset,
        swapCommit,
      )
      outcome.finish()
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
      if (e === cancellation || isPasskeyCancelled(e)) {
        outcome.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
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
      {/* Only the processor tip is added on top of the typed amount; a swap route's remaining fees
          come out of the burn, so its figure carries no leading plus. */}
      <div className="ww-deposit__fact">
        <span>Fee</span>
        <b>
          {feeDisplay === undefined
            ? "$--"
            : `${receiveOption.direct ? "+" : ""}${usdFigure(feeDisplay)}`}
        </b>
      </div>
      {!receiveOption.direct && <SwapFeeNote state={quote} amountAtomic={chargedAtomic} />}
      <hr className="ww-divider" />
      <div className="ww-deposit__fact">
        <span>Total</span>
        <b>{charged ? usdFigure(charged) : "$--"}</b>
      </div>
    </div>
  )

  return (
    <Modal variant="bare" label="Withdraw" className="ww-deposit-warning ww-fund" onClose={phase === "working" ? undefined : onClose}>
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
                  aria-label="Amount"
                  inputMode="decimal"
                  autoFocus
                  data-autofocus
                  placeholder={`Minimum ${usdFigure(String(minimum))}`}
                  value={amount}
                  onChange={(e) => setAmount(decimalInput(e.target.value))}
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
            title={busy ? "Another transaction in progress…" : ready ? "Confirm Withdrawal" : "Connecting…"}
            isDisabled={!ready || !valid || overspent || !confirmable || busy}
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
    </Modal>
  )
}
