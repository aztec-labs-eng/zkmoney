/**
 * The Standard/Faster choice every tipped burn offers. A flow reads the choice, prices its fee with
 * `pricedTip`, then settles the tip it burns against what it can afford.
 */
import { fasterIsWorthIt, type FasterWithdrawal } from "./fasterOffers"

export type WithdrawalSpeed = "standard" | "faster"

/** The most a tip may cost for Faster to be the opening choice: 2 DAI. */
export const FASTER_DEFAULT_MAX_TIP = 2n * 10n ** 18n
/** Faster opens only when the tip is at most this share of the amount, in percent. */
export const FASTER_DEFAULT_MAX_TIP_PERCENT = 10n

/** Whether a choice nobody has made yet opens on Faster: a proven-useful tip that is cheap in absolute and relative terms. */
export const opensOnFaster = (offer: FasterWithdrawal, amount: bigint) =>
  offer.measured &&
  offer.proverTip <= FASTER_DEFAULT_MAX_TIP &&
  offer.proverTip * 100n <= amount * FASTER_DEFAULT_MAX_TIP_PERCENT

/**
 * The speed a choice opens on, decided once by {@link opensOnFaster} from the first settled offer,
 * so re-quotes around the limit never flip it. An inactive choice clears it, to decide again when
 * the flow reopens.
 */
export function openingSpeed(
  opening: WithdrawalSpeed | undefined,
  {
    active,
    offer,
    amount,
  }: {
    active: boolean
    /** The settled offer: one no newer quote is out for, or a held one. */
    offer?: FasterWithdrawal
    /** What the burn moves, in the tip's token. */
    amount?: bigint
  },
): WithdrawalSpeed | undefined {
  if (!active) return undefined
  if (opening !== undefined || !offer || amount === undefined) return opening
  return opensOnFaster(offer, amount) ? "faster" : "standard"
}

/** What a speed costs against the offer. */
export interface SpeedTerms {
  /** No tip would help: Faster shows as chosen and the burn carries none. */
  settled: boolean
  /** The flow cannot cover the offer's tip, so Faster is refused and the choice falls back. */
  blocked: boolean
  /** The tip to price the fee with: the chosen one, before affordability is known. */
  pricedTip: bigint
  /** What the burn carries. */
  proverTip: bigint
}

/**
 * The terms of `speed` against `offer`. A held offer, one a planned burn is bound to, stands
 * whatever later quotes say, so it is neither settled nor blocked. `covers` says whether the flow
 * can afford the offer's tip; undefined while that is unknown, which blocks nothing.
 */
export function speedTerms({
  speed,
  offer,
  held = false,
  covers,
}: {
  speed: WithdrawalSpeed
  offer?: FasterWithdrawal
  held?: boolean
  covers?: boolean
}): SpeedTerms {
  const settled = !held && !!offer && !fasterIsWorthIt(offer)
  const pricedTip = speed === "faster" && offer && !settled ? offer.proverTip : 0n
  const blocked = !!offer && !settled && !held && covers === false
  return { settled, blocked, pricedTip, proverTip: blocked ? 0n : pricedTip }
}
