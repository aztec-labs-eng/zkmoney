import { useState } from "react"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { useSavings } from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { amountError, decimalInput, usdAtomic, usdAtomicFloor } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { DepositFact } from "../../ui/screens/DepositFact"
import { apyPercent } from "./EarningsCalculator"
import { paybackLabel } from "./MoveFundsSheet"
import {
  bufferAtomic,
  restartIdleWatch,
  useSavingsRoundTrip,
  useSavingsSuggestionSettings,
  type RoundTripState,
} from "./savingsDefault"

/** What the costs are shown for when Main holds nothing over the buffer. */
const EXAMPLE_AMOUNT = parseUnits("1000", DEFAULT_DECIMALS)

export const SUGGESTION_RULE =
  "When Main Account stays above this amount for 7 days, Home suggests moving the rest to Savings. Nothing moves until you review and confirm each move."
export const RATE_CAVEAT =
  "The rate is variable and set by Sky. Figures use today's rate and fees, which change."

/** Signed rate to one decimal; a net rate can fall below zero. */
const netPercent = (rate: number) => `${rate < 0 ? "−" : ""}${apyPercent(Math.abs(rate))}`

/** The round trip's facts: the rate, both fees, the break-even time and the net rate. */
export function RoundTripFacts({ state, apy }: { state: RoundTripState; apy?: number }) {
  const { trip, quoting, error } = state
  const figure = (value: bigint | undefined) =>
    quoting ? "…" : value === undefined ? "$--" : usdAtomic(value)
  const breakEven =
    quoting || !trip
      ? "…"
      : Number.isFinite(trip.breakEvenYears)
      ? `About ${paybackLabel(trip.breakEvenYears)}`
      : "Never at this rate"
  return (
    <>
      <div className="ww-sheet__facts">
        <DepositFact label="Current APY">
          <b>{apy === undefined ? "Unavailable" : apyPercent(apy)}</b>
        </DepositFact>
        <DepositFact label="Fee to move in">
          <b>{figure(trip?.in.fee)}</b>
        </DepositFact>
        <DepositFact label="Fee to move back out">
          <b>{figure(trip?.out.fee)}</b>
        </DepositFact>
        <hr className="ww-divider" />
        <DepositFact label="Earns back both fees in">
          <b>{breakEven}</b>
        </DepositFact>
        <DepositFact label="Net rate over 12 months">
          <b>{quoting || trip?.netApy === undefined ? "…" : netPercent(trip.netApy)}</b>
        </DepositFact>
      </div>
      {error && <span className="ww-pay__error">{error}</span>}
    </>
  )
}

/**
 * The one choice that makes Savings the place for idle funds: a buffer Main keeps, and suggestions
 * for the rest. It shows what moving there and back costs before the user turns it on.
 */
export function SavingsDefaultSheet({
  main,
  onClose,
}: {
  /** Main's settled balance; undefined while unknown. */
  main: bigint | undefined
  onClose: () => void
}) {
  const settings = useSavingsSuggestionSettings()
  const { position } = useSavings()
  const [buffer, setBuffer] = useState(settings.buffer)
  const bufferValue = bufferAtomic(buffer)
  const over = main !== undefined && bufferValue !== undefined ? main - bufferValue : undefined
  const example = over !== undefined && over > 0n ? over : EXAMPLE_AMOUNT
  const state = useSavingsRoundTrip(example)

  const save = async () => {
    if (bufferValue === undefined) return
    // A new buffer or a new opt-in counts Main's time above it from now.
    if (!settings.enabled || buffer !== settings.buffer) restartIdleWatch()
    await settings.setBuffer(buffer)
    await settings.setEnabled(true)
    onClose()
  }
  const turnOff = async () => {
    await settings.setEnabled(false)
    onClose()
  }

  return (
    <Modal variant="bare" label="Idle funds" className="ww-deposit-warning" onClose={onClose}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <GradientText size={24} weight={700}>
        Keep idle funds in Savings
      </GradientText>
      <div className="ww-fund__fields">
        <span className="ww-fund__label">Keep in Main Account</span>
        <label className="ww-deposit__input ww-fund__amount">
          <span>
            <input
              aria-label="Keep in Main Account"
              inputMode="decimal"
              placeholder="$0.00"
              value={buffer}
              onChange={(e) => setBuffer(decimalInput(e.target.value))}
            />
          </span>
        </label>
        {amountError(buffer) && <span className="ww-pay__error">{amountError(buffer)}</span>}
        <p className="ww-sheet__note">{SUGGESTION_RULE}</p>
        <p className="ww-sheet__note">
          {over !== undefined && over > 0n
            ? `For the ${usdAtomicFloor(over)} Main Account holds over that, moved today:`
            : `For ${usdAtomicFloor(EXAMPLE_AMOUNT)} moved today:`}
        </p>
        <RoundTripFacts state={state} apy={position?.apy} />
        <p className="ww-sheet__note">{RATE_CAVEAT}</p>
      </div>
      <PrimaryGradientButton
        title={settings.enabled ? "Save" : "Turn on suggestions"}
        isDisabled={bufferValue === undefined}
        onClick={() => void save()}
        style={{ width: "100%", height: 48 }}
      />
      {settings.enabled && (
        <button
          type="button"
          className="zkm-btn-reset ww-savings__off"
          onClick={() => void turnOff()}
        >
          Turn off suggestions
        </button>
      )}
    </Modal>
  )
}
