import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { SAVINGS_SUGGESTION_MAX_BREAK_EVEN_YEARS, useSavings } from "@obsidion/front-core"
import { floorToCents, usdAtomic, usdAtomicFloor } from "../../ui/format"
import { apyPercent } from "./EarningsCalculator"
import { paybackLabel } from "./MoveFundsSheet"
import { useIdleSavings, useSavingsRoundTrip } from "./savingsDefault"

/**
 * Home's suggestion to move Main's idle funds to Savings, once the user opted in and the funds
 * over the buffer earn back the moves in and out within a year. Review opens the move sheet, where
 * the user confirms the move; nothing moves from here.
 */
export function IdleSavingsSuggestion({
  main,
  onReview,
}: {
  /** Main's settled balance; undefined while unknown. */
  main: bigint | undefined
  /** Opens the move in at this amount; the sheet adds its fee on top. */
  onReview: (amount: string) => void
}) {
  const { available, position } = useSavings()
  const { idle, snooze } = useIdleSavings(available ? main : undefined)
  const { trip } = useSavingsRoundTrip(idle)
  const apy = position?.apy
  if (
    idle === undefined ||
    !trip ||
    apy === undefined ||
    trip.netApy === undefined ||
    trip.breakEvenYears > SAVINGS_SUGGESTION_MAX_BREAK_EVEN_YEARS
  )
    return null
  return (
    <section className="ww-savings__card ww-savings__suggest" aria-label="Savings suggestion">
      <h3>{usdAtomicFloor(idle)} has stayed in Main Account for 7 days or more</h3>
      <p className="ww-sheet__note">
        {`At today's ${apyPercent(apy)} APY, Savings earns back the ${usdAtomic(
          trip.fee,
        )} to move in and back out in about ${paybackLabel(
          trip.breakEvenYears,
        )}. Net of both fees, that is ${apyPercent(
          trip.netApy,
        )} over 12 months. The rate is variable.`}
      </p>
      <div className="ww-savings__suggest-actions">
        <button type="button" className="zkm-btn-reset ww-savings__off" onClick={snooze}>
          Not now
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-savings__review"
          onClick={() => onReview(floorToCents(trip.in.net, DEFAULT_DECIMALS))}
        >
          Review move
        </button>
      </div>
    </section>
  )
}
