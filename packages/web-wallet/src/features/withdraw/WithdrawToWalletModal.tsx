import { Modal } from "../../ui/Modal"
import { useEffect, useRef, useState } from "react"
import { formatUnits, parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  NOMINAL_USD_VALUATION,
  upsertSavedL1WalletContact,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useBalance,
  useContractServiceContext,
  withdrawalLimits,
  withdrawalMax,
} from "@obsidion/front-core"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { chargedAmount } from "../deposit/DepositFromWalletModal"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { amountError, decimalInput, parseAmount, usdFigure } from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { useUserFlowActive } from "../provingGate"
import { useBusyLabel } from "../operations/operations"
import { OperationHandOff } from "../operations/OperationHandOff"
import { SponsoredActionNotice, useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { TeeSignerNotice } from "../../ui/TeeSignerNotice"
import { Warning } from "../../ui/Warning"
import { submitSponsoredWithdrawal, type WithdrawStage } from "./withdrawGateway"
import { getConfig } from "../../config/env"
import {
  FEE_UNAVAILABLE_COPY,
  swapFloorAtomic,
  SwapFeeNote,
  SwapGasWarning,
  useSwapSimulation,
  WithdrawalEstimate,
  withdrawalFeeDisplay,
} from "./withdrawQuote"
import { withdrawalReceiveAsset, type WithdrawalReceiveAsset } from "./withdrawAssets"
import { WithdrawalAssetPicker } from "./WithdrawalAssetPicker"
import { estimateText, WithdrawReview } from "./WithdrawReview"
import { recordBurnDuration } from "./burnTiming"
import { fasterIsWorthIt, useFasterWithdrawal } from "./useFasterWithdrawal"
import {
  WithdrawalSpeedChecking,
  WithdrawalSpeedPicker,
  type WithdrawalSpeed,
} from "./WithdrawalSpeedPicker"
import {
  LimitNotice,
  OperationLimits,
  usdFigureGrouped,
  type LimitProblem,
} from "../limits/publicLimit"
import { LimitsInfoButton } from "../limits/AboutLimitsSheet"

const bigIntMax = (a: bigint, b: bigint) => (a > b ? a : b)

/**
 * Amount entry → confirmation → sponsored L2 burn to the given L1 recipient.
 *
 * The passkey ceremony is the last beat needing the user: the modal holds them through the prepare
 * and sign beats, then `OperationHandOff` closes it while the burn carries on under the bell, with
 * no cancel since the burn is away. Cancel is only honoured while
 * the burn is still building; past that the passkey sheet's own dismiss is the way out, and it fails
 * the withdrawal pre-mine. `onDone` fires once per burn: at the hand-off, or when it mines first.
 */
export function WithdrawToWalletModal({
  recipient,
  walletName,
  receiveAsset: initialAsset = "DAI",
  recipientIsContract,
  onClose,
  onDone,
}: {
  recipient: Address
  /** User label for the destination; saved with the contact on success. */
  walletName?: string
  /** The output the sheet opens on: DAI burns straight to the recipient; anything else routes
   *  through oxide's swap escrow (see `submitSponsoredWithdrawal`). */
  receiveAsset?: WithdrawalReceiveAsset
  /** The ETH route pays with a plain transfer, which a contract can reject. */
  recipientIsContract?: boolean
  onClose: () => void
  onDone: () => void
}) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()
  const { screener, verdict, cleared, rescreen } = useScreenedAddress(recipient, "withdraw")

  const [phase, setPhase] = useState<"amount" | "confirm" | "working">("amount")
  const [stage, setStage] = useState<WithdrawStage>("building")
  const [amount, setAmount] = useState("")
  const [receiveAsset, setReceiveAsset] = useState(initialAsset)
  const [failedOnce, setFailedOnce] = useState(false)
  const [speed, setSpeed] = useState<WithdrawalSpeed>("standard")
  const cancelled = useRef(false)
  const left = useRef(false)

  const outcome = useProvingOutcome("withdraw")

  const leave = () => {
    left.current = true
    outcome.finish()
    onDone()
  }

  const parsed = parseAmount(amount)
  const receiveOption = withdrawalReceiveAsset(receiveAsset)
  const tipDisplay = formatUnits(WITHDRAW_RELAYER_TIP, DEFAULT_DECIMALS)
  // The typed amount is what leaves the balance, so it is the burn. `charged` is its decimal-safe
  // parse: undefined for anything the burn would reject, which gates the exact-units comparisons
  // below that would otherwise throw on bad input.
  const charged = chargedAmount(amount, "0", DEFAULT_DECIMALS)
  const chargedAtomic = charged !== undefined ? parseUnits(charged, DEFAULT_DECIMALS) : undefined
  // Kept through the working phase, so a failed or cancelled burn comes back to the same choice.
  const { offer: faster, loading: fasterLoading } = useFasterWithdrawal({
    active: phase !== "amount",
    node: obsidionWallet?.node,
  })
  // A swap simulation nets its own fees off its input, so it is priced on the burn.
  const quote = useSwapSimulation({
    receiveAsset,
    amountAtomic: chargedAtomic,
    recipient,
    network: getConfig().network,
    proverTip: speed === "faster" && faster && fasterIsWorthIt(faster) ? faster.proverTip : 0n,
  })
  // No tip would help: the burn is already as fast as it can be, so Faster shows as settled.
  const fasterSettled = !!faster && !fasterIsWorthIt(faster)
  // Judged only on a priced fee: an unread one blocks Confirm on its own.
  const fasterBlocked =
    faster &&
    !fasterSettled &&
    quote.fee &&
    (chargedAtomic === undefined ||
      chargedAtomic <= quote.fee.floorAtomic - quote.fee.proverTip + faster.proverTip)
      ? "The amount can't cover the tip"
      : undefined
  const proverTip =
    speed === "faster" && faster && !fasterSettled && !fasterBlocked ? faster.proverTip : 0n
  useEffect(() => {
    if (!faster || fasterBlocked) setSpeed("standard")
  }, [faster, fasterBlocked])
  const feeDisplay = withdrawalFeeDisplay(quote)
  // What the recipient loses to the fee on a direct route. A swap escrow takes its remaining fees
  // out of the burn itself, so only the withdrawal relayer tip comes off here.
  const chargeDisplay = receiveOption.direct ? feeDisplay : tipDisplay
  // A swap route must leave the escrow something to swap once the tips and the portal's FPC cut come
  // out, or the plan throws at submit. That floor is priced live, off the relayer's simulated gas.
  // A route that cannot be priced has no fee to charge and no tip to commit to, so it never
  // validates.
  const swapMinimumAtomic = receiveOption.direct ? 0n : swapFloorAtomic(quote)
  // The fee comes out of the burn, so a withdrawal at or below it would pay the recipient nothing.
  const chargeAtomic =
    chargeDisplay !== undefined ? parseUnits(chargeDisplay, DEFAULT_DECIMALS) : undefined
  const floorAtomic = bigIntMax(swapMinimumAtomic, chargeAtomic ?? 0n)
  const minimum = Math.max(1, Number(formatUnits(floorAtomic, DEFAULT_DECIMALS)))
  // The balance is the deployment's settlement token, which policy values at a stated $1.
  const valuation = NOMINAL_USD_VALUATION
  const limits =
    chargedAtomic !== undefined
      ? withdrawalLimits({ debitAtomic: chargedAtomic, decimals: DEFAULT_DECIMALS, valuation })
      : undefined
  const problem: LimitProblem | undefined =
    limits?.publicLimit === "valuation-unavailable"
      ? "valuation"
      : limits?.publicLimit === "over"
      ? "public"
      : limits?.protocolCeiling === "over"
      ? "protocol"
      : undefined
  const valid =
    charged !== undefined &&
    chargeAtomic !== undefined &&
    parsed >= 1 &&
    parseUnits(amount, DEFAULT_DECIMALS) > floorAtomic &&
    quote.fee !== undefined &&
    !problem
  // The tip the burn commits to is the one on screen: a swap confirms only off a settled simulation.
  const swapCommit =
    !receiveOption.direct && quote.status === "ready" && quote.fee && quote.estimate
      ? { relayerTip: quote.fee.swapRelayerTip, ...quote.estimate }
      : undefined
  // Likewise the prover tip: the fee on screen was priced with the one the burn will carry.
  const confirmable =
    (receiveOption.direct || swapCommit !== undefined) && quote.fee?.proverTip === proverTip
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  // Checked apart from `valid`: an amount over both the balance and the limit names the balance.
  const overspent =
    assetsLoaded &&
    chargedAtomic !== undefined &&
    chargedAtomic > (walletAsset?.balanceAtomic ?? 0n)
  // The fee comes out of what is typed, so MAX needs no room for it.
  const max = walletAsset
    ? withdrawalMax({
        spendableAtomic: walletAsset.balanceAtomic,
        decimals: DEFAULT_DECIMALS,
        valuation,
      })
    : undefined
  const maxAmount =
    max?.status === "available" ? formatUnits(max.atomic, DEFAULT_DECIMALS) : undefined
  const floorFigure = usdFigure(formatUnits(floorAtomic, DEFAULT_DECIMALS))
  const short =
    assetsLoaded &&
    walletAsset &&
    quote.fee !== undefined &&
    walletAsset.balanceAtomic <= floorAtomic
      ? `Your balance can't cover the withdrawal fee (${floorFigure}).`
      : undefined
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const feeFigure = feeDisplay === undefined ? "$--" : usdFigure(feeDisplay)
  // What is left of the burn once the whole fee is out, in the burned asset.
  const sent =
    valid && chargedAtomic !== undefined
      ? usdFigure(formatUnits(chargedAtomic - floorAtomic, DEFAULT_DECIMALS))
      : "$--"
  const unsponsored = useSponsoredActionBlock(phase === "confirm")

  const run = async () => {
    if (!valid) return
    if (failedOnce) fireEvent("retry_clicked", { flow: "withdraw" })
    outcome.start("building")
    setPhase("working")
    setStage("building")
    const cancellation = new Error("Cancelled")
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
          // Only here. `submitting` lands after the burn has mined, and the gateway answers a
          // cancel by dropping the record — past this point that would erase a real withdrawal.
          if (s === "proving" && cancelled.current) throw cancellation
          outcome.updateStage(s)
          setStage(s)
        },
        walletName,
        receiveAsset,
        swapCommit,
        proverTip,
      )
      outcome.finish()
      // The sponsored send resolves only after the L2 receipt, so submitted == L2 mined here;
      // duration spans confirm → mine (the prove-phase split rides tx_timing, flow "withdraw").
      if (record.phase !== "submitting") {
        const durationMs = elapsed()
        void recordBurnDuration(durationMs)
        fireEvent("withdraw_submitted", {
          duration_ms: durationMs,
          amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
        })
      }
      void upsertSavedL1WalletContact({ address: recipient, name: walletName })
      if (!left.current) onDone()
    } catch (e) {
      if (e === cancellation || isPasskeyCancelled(e)) {
        outcome.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
      fireEvent("action_failed", { action: "withdraw:submit", code: failureCode(e) })
      if (left.current) return
      showReportableError(e, "withdraw:submit")
      setFailedOnce(true)
      setPhase("confirm")
    }
  }

  // No dismissing mid-burn: the record is already seeded and the proof cannot be abandoned safely.
  const dismiss = phase === "working" ? undefined : onClose

  return (
    <Modal
      variant="bare"
      label="Withdraw"
      className={phase === "confirm" ? "ww-deposit-warning ww-sheet--detail" : "ww-deposit-warning"}
      onClose={dismiss}
    >
      {phase !== "working" && (
        <>
          <div className="ww-deposit-warning__close">
            <TopNavIconButton icon="x" ariaLabel="Close" onClick={dismiss} />
          </div>
          {phase === "confirm" && (
            <span className="ww-deposit__connect-icon">
              <Icon name="tray-withdraw" size={24} color="#fff" />
            </span>
          )}
          <GradientText size={24} weight={700}>
            Withdraw
          </GradientText>
          <TeeSignerNotice />
        </>
      )}

      {phase === "amount" && (
        <>
          <div className="ww-fund__fields">
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>Amount from your balance</span>
              <span>
                Available: <b>{usdFigureGrouped(String(walletBalance))}</b>
              </span>
            </span>
            <label className="ww-deposit__input ww-fund__amount">
              <span>
                <input
                  aria-label="Amount from your balance"
                  inputMode="decimal"
                  autoFocus
                  data-autofocus
                  placeholder={`Minimum ${usdFigureGrouped(String(minimum))}`}
                  value={amount}
                  onChange={(e) => setAmount(decimalInput(e.target.value))}
                />
                <small>{usdFigureGrouped(String(Number.isFinite(parsed) ? parsed : 0))}</small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  disabled={!maxAmount}
                  onClick={() => maxAmount && setAmount(maxAmount)}
                >
                  MAX
                </button>
                <WithdrawalAssetPicker inline value={receiveAsset} onChange={setReceiveAsset} />
              </span>
            </label>
            <OperationLimits
              operation="withdrawal"
              minimum={usdFigureGrouped(String(minimum))}
              info={
                <LimitsInfoButton
                  topic="limit"
                  label="About the withdrawal limit"
                  capacity={{ kind: "active" }}
                />
              }
            />
            {short ? (
              <span className="ww-pay__error">{short}</span>
            ) : problem && !overspent ? (
              <LimitNotice
                operation="withdrawal"
                problem={problem}
                maximum={
                  maxAmount && max?.status === "available" && max.bound !== "protocol-ceiling"
                    ? usdFigureGrouped(maxAmount)
                    : undefined
                }
                onUseMaximum={maxAmount ? () => setAmount(maxAmount) : undefined}
              />
            ) : (
              overspent && <span className="ww-pay__error">Balance not enough</span>
            )}
            {amountError(amount) && <span className="ww-pay__error">{amountError(amount)}</span>}
            <div className="ww-deposit__input ww-sheet__fact">
              <span>Withdrawal fee</span>
              <b style={{ fontSize: 14 }}>{feeFigure}</b>
            </div>
            {receiveOption.direct ? (
              quote.status === "unavailable" && <Warning title={FEE_UNAVAILABLE_COPY} />
            ) : (
              <>
                <SwapFeeNote state={quote} />
                <div className="ww-fund__label">
                  <WithdrawalEstimate receiveAsset={receiveAsset} state={quote} />
                </div>
                <SwapGasWarning state={quote} amountAtomic={chargedAtomic} />
              </>
            )}
            {recipientIsContract && receiveAsset === "ETH" && (
              <Warning title="This address is a contract">
                The ETH route pays it with a plain transfer, and a contract that rejects ETH would
                leave the funds stuck at the swap escrow. Pick a different address, or receive USDC
                or USDT instead.
              </Warning>
            )}
            {!cleared && (
              <ScreeningNotice
                verdict={verdict}
                checkingCopy="Checking address…"
                blockedFallback="This address can't receive withdrawals."
                errorCopy="Couldn't verify this address. Check your internet connection or try another address."
                onRetry={rescreen}
              />
            )}
          </div>
          <PrimaryGradientButton
            title="Review"
            isDisabled={!valid || overspent || !cleared}
            onClick={() => setPhase("confirm")}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}

      {phase === "confirm" && (
        <>
          <div className="ww-fund__fields">
            <WithdrawReview
              recipient={recipient}
              walletName={walletName}
              asset={receiveAsset}
              send={
                receiveOption.direct ? sent : `${sent} ≈ ${estimateText(swapCommit, receiveAsset)}`
              }
              fee={feeFigure}
              total={charged ? usdFigure(charged) : "$--"}
              speed={
                faster ? (
                  <WithdrawalSpeedPicker
                    value={speed}
                    onChange={setSpeed}
                    faster={faster}
                    settled={fasterSettled}
                    fasterBlocked={fasterBlocked}
                  />
                ) : (
                  fasterLoading && <WithdrawalSpeedChecking />
                )
              }
            />
            {/* Reachable when the balance lands after review — the CTA is dead without this. */}
            {overspent && <span className="ww-pay__error">Balance not enough</span>}
          </div>
          <SponsoredActionNotice reason={unsponsored} />
          <PrimaryGradientButton
            title={busy ? busyLabel : ready ? "Confirm withdrawal" : "Connecting…"}
            isDisabled={!ready || !valid || overspent || !confirmable || busy || !!unsponsored}
            onClick={run}
            style={{ width: "100%" }}
          />
        </>
      )}

      {phase === "working" && (
        <OperationHandOff
          onLeave={leave}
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
