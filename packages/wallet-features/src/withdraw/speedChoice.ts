/** The rules of the Standard/Faster choice every tipped burn offers. */
import type { FasterWithdrawal } from "@obsidion/front-core/headless"
import type { WithdrawalSpeed } from "./withdrawalSpeed"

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
 * Whether Faster is refused: a tip that would help, on an offer no planned burn holds, that the flow
 * cannot afford. An unknown `covers` refuses nothing.
 */
export const selectFasterBlocked = (
  offer: Pick<FasterWithdrawal, "proverTip"> | undefined,
  settled: boolean,
  held: boolean,
  covers: boolean | undefined,
) => !!offer && !settled && !held && covers === false

/**
 * Whether a withdrawal of `amount` covers Fast's tip. On Ethereum the tip comes out of the fee the
 * amount already clears, so nothing is refused. Off it, the bridge's escrow gets what is left after
 * the withdrawal's `ownFee` (its fee and relayer tip), so the amount must exceed that plus the tip.
 * Undefined, which refuses nothing, on Ethereum and while any input is unknown.
 */
export const coversFastTip = (
  onL1: boolean,
  amount: bigint | undefined,
  ownFee: bigint | undefined,
  tip: bigint | undefined,
) =>
  onL1 || amount === undefined || ownFee === undefined || tip === undefined
    ? undefined
    : amount > ownFee + tip

/** The tip a burn carries: the offer's on Faster, unless no tip would help or Faster is refused. */
export const selectSpeedTip = (
  speed: WithdrawalSpeed,
  offer: Pick<FasterWithdrawal, "proverTip"> | undefined,
  settled: boolean,
  blocked = false,
) => (speed === "faster" && offer && !settled && !blocked ? offer.proverTip : 0n)

/** A live withdrawal speed offer as a front receives it. */
export interface SpeedOfferSnapshot {
  /** The first speed quote is still out. */
  loading: boolean
  /** Standard exit ETA in seconds from now, when known. */
  standardEtaSeconds?: number
  /** Fast exit details when an offer stands. */
  faster?: {
    proverTip: bigint
    etaSeconds: number
    /** No tip would save enough time: Fast is selected with zero tip. */
    settled: boolean
  }
}

/** The resolved speed state a withdrawal form shows and submits. */
export interface WithdrawalSpeedView {
  /** The first speed quote is still out. */
  loading: boolean
  /** Selected speed: undefined while loading with no offer yet. */
  selected: WithdrawalSpeed | undefined
  /** No tip would save enough time: Fast is selected with zero tip and both cards stay disabled. */
  settled: boolean
  /** Fast is offered and not settled, but the flow cannot cover the tip. */
  blocked: boolean
  /** Prover tip the burn carries, in base units (0n for Standard, settled, or blocked). */
  proverTip: bigint
  /** Base fee plus prover tip in base units, once the first speed quote and base fee resolve. */
  totalFeeAtomic?: bigint
  /** Standard exit ETA in seconds from now, when known. */
  standardEtaSeconds?: number
  /** Fast exit details when an offer stands. */
  faster?: NonNullable<SpeedOfferSnapshot["faster"]>
}

/**
 * Resolves a withdrawal's speed choice from a live speed offer and the user's pick. Opens on Fast
 * whenever an offer stands and `covers` does not refuse it, falling back to Standard when no offer
 * stands or `covers` is false. Leaves `totalFeeAtomic` undefined while the first quote is loading
 * so the form never prices Standard early.
 */
export function selectWithdrawalSpeed(
  offer: SpeedOfferSnapshot | undefined,
  picked: WithdrawalSpeed | undefined,
  covers: boolean | undefined,
  baseFee?: bigint,
): WithdrawalSpeedView {
  const faster = offer?.faster
  const standardEtaSeconds = offer?.standardEtaSeconds
  const loading = !offer || (!faster && offer.loading)
  if (loading) {
    return {
      loading: true,
      selected: undefined,
      settled: false,
      blocked: false,
      proverTip: 0n,
      totalFeeAtomic: undefined,
      standardEtaSeconds,
    }
  }
  if (!faster) {
    return {
      loading: false,
      selected: "standard",
      settled: false,
      blocked: false,
      proverTip: 0n,
      totalFeeAtomic: baseFee,
      standardEtaSeconds,
    }
  }
  if (faster.settled) {
    return {
      loading: false,
      selected: "faster",
      settled: true,
      blocked: false,
      proverTip: 0n,
      totalFeeAtomic: baseFee,
      standardEtaSeconds,
      faster,
    }
  }
  const blocked = selectFasterBlocked(faster, false, false, covers)
  const selected: WithdrawalSpeed = blocked ? "standard" : picked ?? "faster"
  const proverTip = selectSpeedTip(selected, faster, false, blocked)
  return {
    loading: false,
    selected,
    settled: false,
    blocked,
    proverTip,
    totalFeeAtomic: baseFee !== undefined ? baseFee + proverTip : undefined,
    standardEtaSeconds,
    faster,
  }
}
