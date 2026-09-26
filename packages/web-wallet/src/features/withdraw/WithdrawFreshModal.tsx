import { Modal } from "../../ui/Modal"
import { useRef, useState } from "react"
import { formatUnits, parseUnits, type Address, type Hex } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  upsertSavedL1WalletContact,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useBalance,
  useContractServiceContext,
} from "@obsidion/front-core"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  AmountChipRow,
  GradientText,
  Icon,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { chargedAmount } from "../deposit/DepositFromWalletModal"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import {
  amountError,
  decimalInput,
  floorToCents,
  parseAmount,
  shortAddr,
  tokenAmount,
  usdFigure,
} from "../../ui/format"
import { useProvingOutcome } from "../../ui/hooks"
import { useUserFlowActive } from "../provingGate"
import { useBusyLabel } from "../operations/operations"
import { OperationHandOff } from "../operations/OperationHandOff"
import type { PayWorkingBeat } from "../contacts/PayWorking"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { TeeSignerNotice } from "../../ui/TeeSignerNotice"
import { getConfig } from "../../config/env"
import { FEE_UNAVAILABLE_COPY, useSwapSimulation, type WithdrawalQuoteState } from "./withdrawQuote"
import { networkHasSwapStack } from "./freshAddressAvailability"
import {
  freshLegBurnAmount,
  resumeFreshAddressFunds,
  submitFreshAddressWithdrawal,
  type FreshLeg,
  type FreshLegQuote,
  type FreshWithdrawStage,
} from "./freshAddressGateway"
import type { WithdrawStage } from "./withdrawGateway"
import { AssetPicker } from "./WithdrawalAssetPicker"
import { FRESH_FUNDS_ASSETS, type FreshFundsAsset } from "./withdrawAssets"
import ethIcon from "../../assets/deposit/ethereum.webp"
import "./WithdrawFreshModal.css"

/** Dollars of the wallet asset that land as ETH, on top of the funds. */
const GAS_CHIPS = [1, 5, 10, 15]
const DEFAULT_GAS = 5
const DEFAULT_FUNDS_ASSET: FreshFundsAsset = "USDC"

const LEG_INDEX: Record<FreshLeg, 1 | 2> = { gas: 1, funds: 2 }
const LEG_TITLE: Record<FreshLeg, string> = {
  gas: "Withdrawal 1 of 2: gas",
  funds: "Withdrawal 2 of 2: funds",
}
const STAGE_BEAT: Record<WithdrawStage, string> = {
  building: "Preparing",
  proving: "Proving privately",
  submitting: "Confirming on Aztec",
}

/** A resume runs no gas leg; the gateway's input still names one. */
const NO_GAS_QUOTE: FreshLegQuote = { relayerTip: 0n, amountOut: 0n, decimals: 18, floorAtomic: 0n }

/** A network without a swap stack cannot price either leg, so the sheet stops at the amount step. */
export const NO_SWAP_STACK_COPY =
  "Swap routes are not available on this network, so this withdrawal cannot be priced here."
/** Every chip sits under the ETH route's floor: no gas share would leave anything to swap. */
export const NO_GAS_CHIP_COPY =
  "No gas share clears the current L1 gas floor. Try again when gas is cheaper."

export const GAS_LEG_PENDING_COPY =
  "The gas withdrawal is still confirming. Send the remaining funds from Activity once it lands."
export const FUNDS_LEG_FAILED_COPY =
  "The gas withdrawal went out, but the funds did not. Send the remaining funds from Activity."

const bigIntMax = (a: bigint, b: bigint) => (a > b ? a : b)
const dollars = (atomic: bigint) => usdFigure(formatUnits(atomic, DEFAULT_DECIMALS))

/** What a leg commits to at confirm; undefined until its route has priced the exact burn. */
function legQuote(state: WithdrawalQuoteState): FreshLegQuote | undefined {
  return state.status === "ready" && state.fee && state.estimate
    ? {
        relayerTip: state.fee.swapRelayerTip,
        amountOut: state.estimate.amountOut,
        decimals: state.estimate.decimals,
        floorAtomic: state.fee.floorAtomic,
      }
    : undefined
}

const estimateText = (quote: FreshLegQuote | undefined, symbol: string) =>
  quote ? `${tokenAmount(formatUnits(quote.amountOut, quote.decimals))} ${symbol}` : "…"

/**
 * Amount entry → review → two sponsored burns to a fresh L1 address: the gas leg (ETH) first, the
 * funds leg (the picked swap output) once the gas leg has mined. Everything is added on top of
 * what the recipient should receive: each leg burns its amount plus its route's floor, and the
 * floor comes from pricing that very burn, so a route is priced twice on a change (once to learn
 * the floor, once with it included).
 *
 * The sheet holds the user through both signatures: `OperationHandOff` mounts only when the funds
 * leg starts proving, so the second passkey ceremony never surprises them from under a closed
 * sheet. Cancel is honored only while the first leg of the run is still building. A failure
 * after the gas leg has mined ends in a notice, never back at confirm: a retry from there would
 * send a second gas leg, and the group's Activity row offers the funds leg alone (`resume`).
 */
export function WithdrawFreshModal({
  recipient,
  walletName,
  resume,
  onClose,
  onDone,
}: {
  recipient: Address
  /** User label for the destination; saved with the contact on success. */
  walletName?: string
  /** The funds leg alone, under a group whose gas leg went out. */
  resume?: { groupId: Hex; fundsDisplay?: string; fundsAsset?: FreshFundsAsset }
  onClose: () => void
  onDone: () => void
}) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()
  const { screener, verdict, cleared, rescreen } = useScreenedAddress(recipient, "withdraw")

  const resuming = resume !== undefined
  const firstLeg: FreshLeg = resuming ? "funds" : "gas"
  const legs: FreshLeg[] = resuming ? ["funds"] : ["gas", "funds"]

  const [phase, setPhase] = useState<"amount" | "confirm" | "working" | "notice">("amount")

  const [notice, setNotice] = useState(GAS_LEG_PENDING_COPY)
  const [stage, setStage] = useState<FreshWithdrawStage>({
    leg: firstLeg,
    index: LEG_INDEX[firstLeg],
    stage: "building",
  })
  const [amount, setAmount] = useState(resume?.fundsDisplay ?? "")
  // MAX sticks: the amount follows the chip, the asset and the priced fee until it is edited.
  const [maxed, setMaxed] = useState(false)
  const [fundsAsset, setFundsAsset] = useState<FreshFundsAsset>(
    resume?.fundsAsset ?? DEFAULT_FUNDS_ASSET,
  )
  const [gasChoice, setGasChoice] = useState(DEFAULT_GAS)
  const [failedOnce, setFailedOnce] = useState(false)
  // The floor each route charges, as last learned from its own quote; the burns carry it on top.
  const [floors, setFloors] = useState({ funds: 0n, gas: 0n })
  const cancelled = useRef(false)
  const left = useRef(false)
  const legReached = useRef<FreshLeg>(firstLeg)

  const outcome = useProvingOutcome("withdraw")
  const network = getConfig().network

  const leave = () => {
    left.current = true
    outcome.finish()
    onDone()
  }

  const parsed = parseAmount(amount)
  // The decimal-safe parse: undefined for anything the burn would reject.
  const charged = chargedAmount(amount, "0", DEFAULT_DECIMALS)
  const fundsAtomic = charged !== undefined ? parseUnits(charged, DEFAULT_DECIMALS) : undefined

  const disabledChips = GAS_CHIPS.filter(
    (v) => parseUnits(String(v), DEFAULT_DECIMALS) < floors.gas,
  )
  const enabledChips = GAS_CHIPS.filter((v) => !disabledChips.includes(v))
  const gas = resuming
    ? 0
    : enabledChips.includes(gasChoice)
    ? gasChoice
    : enabledChips[0] ?? gasChoice
  const gasAtomic = parseUnits(String(gas), DEFAULT_DECIMALS)

  const fundsQuote = useSwapSimulation({
    receiveAsset: fundsAsset,
    amountAtomic: charged !== undefined ? freshLegBurnAmount(charged, floors.funds) : undefined,
    recipient,
    network,
  })
  const ethQuote = useSwapSimulation({
    // A resume sends no gas leg: price the direct route instead, which reads one portal value.
    receiveAsset: resuming ? "DAI" : "ETH",
    amountAtomic: resuming ? undefined : freshLegBurnAmount(String(gas), floors.gas),
    recipient,
    network,
  })
  // A floor learned this render re-prices the burn at once, before anything is committed.
  const learned = {
    funds: fundsQuote.fee?.floorAtomic ?? 0n,
    gas: resuming ? 0n : ethQuote.fee?.floorAtomic ?? 0n,
  }
  if (learned.funds !== floors.funds || learned.gas !== floors.gas) setFloors(learned)

  const quotes = { funds: legQuote(fundsQuote), gas: resuming ? NO_GAS_QUOTE : legQuote(ethQuote) }
  const feeAtomic = resuming
    ? fundsQuote.fee?.floorAtomic
    : fundsQuote.fee && ethQuote.fee
    ? fundsQuote.fee.floorAtomic + ethQuote.fee.floorAtomic
    : undefined
  const totalAtomic =
    fundsAtomic !== undefined && feeAtomic !== undefined
      ? fundsAtomic + gasAtomic + feeAtomic
      : undefined
  const unavailable =
    fundsQuote.status === "unavailable" || (!resuming && ethQuote.status === "unavailable")
  const valid =
    charged !== undefined &&
    parsed >= 1 &&
    quotes.funds !== undefined &&
    quotes.gas !== undefined &&
    !disabledChips.includes(gas)
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  const overspent =
    assetsLoaded &&
    valid &&
    totalAtomic !== undefined &&
    totalAtomic > (walletAsset?.balanceAtomic ?? 0n)
  // The gas and the fees ride on top, so MAX leaves room for them; a fee not yet priced takes
  // nothing until it lands.
  const maxAmount = walletAsset
    ? floorToCents(
        bigIntMax(walletAsset.balanceAtomic - gasAtomic - (feeAtomic ?? 0n), 0n),
        DEFAULT_DECIMALS,
      )
    : undefined
  if (maxed && maxAmount !== undefined && maxAmount !== amount) setAmount(maxAmount)
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const destination = walletName ? `${walletName} · ${shortAddr(recipient)}` : shortAddr(recipient)
  const feeText = feeAtomic !== undefined ? dollars(feeAtomic) : "$--"

  const run = async () => {
    if (!valid || !quotes.funds || !quotes.gas) return
    if (failedOnce) fireEvent("retry_clicked", { flow: "withdraw" })
    outcome.start("building")
    setPhase("working")
    setStage({ leg: firstLeg, index: LEG_INDEX[firstLeg], stage: "building" })
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    legReached.current = firstLeg
    fireEvent("withdraw_confirmed")
    const elapsed = lapTimer()
    // A burn resolves only after its L2 receipt, so submitted == L2 mined; duration spans
    // confirm → mine (the prove-phase split rides tx_timing, flow "withdraw").
    const submitted = (legDollars: number) =>
      fireEvent("withdraw_submitted", {
        duration_ms: elapsed(),
        amount_bucket: amountBucket(BigInt(Math.floor(legDollars)), 0),
      })
    const input = {
      recipient,
      recipientAlias: walletName,
      fundsDisplay: charged,
      gasDisplay: String(gas),
      fundsAsset,
      quotes: { funds: quotes.funds, gas: quotes.gas },
    }
    const onStage = (s: FreshWithdrawStage) => {
      // Only here. `submitting` lands after the burn has mined, and the gateway answers a cancel
      // by dropping the record — past this point that would erase a real withdrawal.
      if (s.leg === firstLeg && s.stage === "proving" && cancelled.current) throw cancellation
      legReached.current = s.leg
      outcome.updateStage(s.stage)
      setStage(s)
    }
    try {
      // The confirm CTA gates on `ready`, so the four context values are present here.
      const deps = {
        wallet: obsidionWallet!,
        account: obsidionAccount!,
        tokenService: tokenService!,
        contractService: contractService!,
        screener,
      }
      const result = resume
        ? await resumeFreshAddressFunds(deps, { ...input, groupId: resume.groupId }, onStage)
        : await submitFreshAddressWithdrawal(deps, input, onStage)
      outcome.finish()
      if (result.gas && result.gas.phase !== "submitting") submitted(gas)
      if (result.funds && result.funds.phase !== "submitting") submitted(parsed)
      void upsertSavedL1WalletContact({ address: recipient, name: walletName })
      if (left.current) return
      if (result.funds) onDone()
      else setPhase("notice")
    } catch (e) {
      const cancel = e === cancellation || isPasskeyCancelled(e)
      if (cancel) outcome.cancel()
      else {
        outcome.finish()
        fireEvent("action_failed", { action: "withdraw:submit", code: failureCode(e) })
      }
      // The funds leg starts only once the gas leg has mined, so reaching it means a withdrawal
      // is on chain whatever failed after.
      const gasMined = !resuming && legReached.current === "funds"
      if (gasMined) {
        submitted(gas)
        void upsertSavedL1WalletContact({ address: recipient, name: walletName })
      }
      if (left.current) return
      if (!cancel) showReportableError(e, "withdraw:submit")
      if (gasMined) {
        setNotice(FUNDS_LEG_FAILED_COPY)
        setPhase("notice")
        return
      }
      if (!cancel) setFailedOnce(true)
      setPhase("confirm")
    }
  }

  // No dismissing mid-burn: the record is already seeded and the proof cannot be abandoned safely.
  const dismiss = phase === "notice" ? onDone : phase === "working" ? undefined : onClose

  const handedOff = stage.leg === "funds" && stage.stage !== "building"

  const ladder = (beat?: PayWorkingBeat) => (
    <div className="ww-pay__working ww-fresh__working">
      <ol className="ww-fresh__ladder" aria-label="Withdrawal progress">
        {legs.map((leg) => {
          const index = LEG_INDEX[leg]
          const state = stage.index > index ? "done" : stage.index === index ? "active" : "todo"
          return (
            <li
              key={leg}
              className={`ww-fresh__step ww-fresh__step--${state}`}
              aria-current={state === "active" ? "step" : undefined}
            >
              <span className="ww-fresh__dot">
                {state === "done" ? (
                  <Icon name="check" size={16} color="var(--accent-green)" />
                ) : (
                  index
                )}
              </span>
              <span className="ww-fresh__text">
                <b>{LEG_TITLE[leg]}</b>
                {state === "active" && (
                  <small>
                    {beat === "signing" ? "Confirm with passkey…" : STAGE_BEAT[stage.stage]}
                  </small>
                )}
              </span>
            </li>
          )
        })}
      </ol>
      {stage.leg === firstLeg && stage.stage === "building" && (
        <button
          type="button"
          className="zkm-btn-reset ww-pay__cancel"
          onClick={() => {
            cancelled.current = true
          }}
        >
          Cancel
        </button>
      )}
      <span className="ww-pay__warn">
        {resuming
          ? "Don't close this screen until the withdrawal is sent."
          : "Don't close this screen until both withdrawals are sent."}
      </span>
    </div>
  )

  return (
    <Modal variant="bare" label="Withdraw" className="ww-deposit-warning ww-fund" onClose={dismiss}>
      {phase !== "working" && (
        <>
          {phase === "confirm" && (
            <div className="ww-fresh__back">
              <TopNavIconButton
                icon="chevron-left"
                ariaLabel="Back"
                onClick={() => setPhase("amount")}
              />
            </div>
          )}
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
          <TeeSignerNotice />
        </>
      )}

      {phase === "amount" && (
        <>
          <div className="ww-fund__fields">
            <span className="ww-fund__label ww-withdraw__amount-label">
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
                  placeholder="Minimum $1"
                  value={amount}
                  onChange={(e) => {
                    setMaxed(false)
                    setAmount(decimalInput(e.target.value))
                  }}
                />
                <small>${valid ? parsed : 0}</small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  onClick={() => setMaxed(true)}
                >
                  MAX
                </button>
              </span>
            </label>
            {overspent && <span className="ww-pay__error">Balance not enough</span>}
            {amountError(amount) && <span className="ww-pay__error">{amountError(amount)}</span>}
            {!resuming && (
              <div className="ww-fresh__card">
                <div className="ww-fresh__card-head">
                  <b>Gas for the address</b>
                  <span className="ww-fresh__tag">Fresh mode</span>
                </div>
                <p className="ww-fresh__card-body">
                  A share arrives as ETH in a second withdrawal, so the address can spend without
                  anyone funding it with gas.
                </p>
                <AmountChipRow
                  className="ww-fresh__chips"
                  values={GAS_CHIPS}
                  glass={false}
                  selectedValue={gas}
                  disabledValues={disabledChips}
                  onSelect={setGasChoice}
                />
                {enabledChips.length > 0 ? (
                  <small className="ww-fresh__lands">
                    About {usdFigure(String(gas))} of ETH lands with the funds.
                  </small>
                ) : (
                  <p className="ww-withdraw__warning" role="status">
                    {NO_GAS_CHIP_COPY}
                  </p>
                )}
              </div>
            )}
            <div className="ww-deposit__facts">
              <AssetPicker
                value={fundsAsset}
                options={FRESH_FUNDS_ASSETS}
                onChange={setFundsAsset}
              />
              <div className="ww-deposit__fact">
                <span>Withdrawal fee</span>
                <b>{feeText}</b>
              </div>
              {unavailable && (
                <p className="ww-withdraw__warning" role="status">
                  {networkHasSwapStack(network) ? FEE_UNAVAILABLE_COPY : NO_SWAP_STACK_COPY}
                </p>
              )}
            </div>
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
            <div className="ww-deposit__facts">
              <div className="ww-deposit__fact ww-fresh__fact--tall">
                <span>To</span>
                <b className="ww-fresh__to">
                  {walletName && <span>{walletName}</span>}
                  <small>{recipient}</small>
                </b>
              </div>
              <div className="ww-deposit__fact">
                <span>Token</span>
                <b>{fundsAsset}</b>
              </div>
              <div className="ww-deposit__fact">
                <span>Send</span>
                <b>
                  {fundsAtomic !== undefined ? dollars(fundsAtomic) : "$--"} ≈{" "}
                  {estimateText(quotes.funds, fundsAsset)}
                </b>
              </div>
              {!resuming && (
                <div className="ww-deposit__fact">
                  <span>Arrives as gas</span>
                  <b>
                    {usdFigure(String(gas))} ≈ {estimateText(quotes.gas, "ETH")}
                  </b>
                </div>
              )}
              <div className="ww-deposit__fact">
                <span>Withdrawal fee</span>
                <b>{feeText}</b>
              </div>
              <hr className="ww-divider" />
              <div className="ww-deposit__fact">
                <span>Sending total</span>
                <b>{totalAtomic !== undefined ? dollars(totalAtomic) : "$--"}</b>
              </div>
              <div className="ww-deposit__fact">
                <span>Network</span>
                <b>
                  <img src={ethIcon} alt="" width={16} height={16} />
                  Ethereum · {resuming ? "1 withdrawal" : "2 withdrawals"}
                </b>
              </div>
            </div>
            {/* Reachable when the balance lands after review — the CTA is dead without this. */}
            {overspent && <span className="ww-pay__error">Balance not enough</span>}
          </div>
          <PrimaryGradientButton
            title={
              busy
                ? busyLabel
                : ready
                ? resuming
                  ? "Send remaining funds"
                  : "Withdraw privately"
                : "Connecting…"
            }
            isDisabled={!ready || !valid || overspent || busy}
            onClick={run}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}

      {phase === "working" &&
        (handedOff ? <OperationHandOff onLeave={leave} renderWorking={ladder} /> : ladder())}

      {phase === "notice" && (
        <>
          <p className="ww-fresh__notice" role="status">
            {notice}
          </p>
          <PrimaryGradientButton
            title="Done"
            onClick={onDone}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}
    </Modal>
  )
}
