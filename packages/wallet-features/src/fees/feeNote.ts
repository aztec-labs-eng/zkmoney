/**
 * The fee line under an amount step's To: nothing, a fee, the last fee faded while the next is
 * priced, a shimmer while the first is priced, or why pricing failed.
 */
export type FeeNote = "none" | "unknown" | { figure: string; stale?: boolean } | { error: string }

/**
 * One rule for every route's amount step. Nothing before an amount. The fee once priced. While a
 * new amount is priced, the last fee faded, or a shimmer when there is none yet. Why pricing failed.
 * Nothing when no price is on its way, such as for an amount or address the step refuses: its
 * error says why, and nothing shimmers that never resolves.
 */
export function selectFeeNote(input: {
  /** An amount is typed. */
  typed: boolean
  /** The fee of the typed amount, once priced. */
  fee?: string
  /** The fee last priced on the same route, kept while a new amount is priced. */
  lastFee?: string
  /** A price for the typed amount is on its way. */
  pricing: boolean
  /** Why the price failed. */
  failed?: string
}): FeeNote {
  const { typed, fee, lastFee, pricing, failed } = input
  if (!typed) return "none"
  const shown = fee ?? lastFee
  if (pricing && shown !== undefined) return { figure: shown, stale: true }
  if (fee !== undefined) return { figure: fee }
  if (failed !== undefined) return { error: failed }
  return pricing ? "unknown" : "none"
}
