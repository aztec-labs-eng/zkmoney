/** The rules of the Standard/Faster choice every tipped burn offers. */
import type { FasterWithdrawal, WithdrawalEta } from "@obsidion/front-core/headless"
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
  offer: FasterWithdrawal | undefined,
  settled: boolean,
  held: boolean,
  covers: boolean | undefined,
) => !!offer && !settled && !held && covers === false

/** The tip a burn carries: the offer's on Faster, unless no tip would help or Faster is refused. */
export const selectSpeedTip = (
  speed: WithdrawalSpeed,
  offer: FasterWithdrawal | undefined,
  settled: boolean,
  blocked = false,
) => (speed === "faster" && offer && !settled && !blocked ? offer.proverTip : 0n)

/**
 * What a review shows of a choice: whether the burn goes fast, which a settled offer counts as, and
 * the ETA of that speed. The offer's ETA while one stands, else the latest quote's standard one.
 */
export function selectSpeedShown(
  choice: { offer?: FasterWithdrawal; settled: boolean; eta?: WithdrawalEta },
  proverTip: bigint,
): { fast: boolean; etaSeconds: number | undefined } {
  const { offer, settled, eta } = choice
  const fast = proverTip > 0n || settled
  const etaSeconds = offer
    ? fast
      ? offer.tippedEtaSeconds
      : offer.standardEtaSeconds
    : eta?.standardSeconds
  return { fast, etaSeconds }
}
