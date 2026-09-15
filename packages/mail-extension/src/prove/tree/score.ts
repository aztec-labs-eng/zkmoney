/**
 * `invoice_escrow::score::pick`, mirrored: the total the escrow settles, from the candidate records
 * the leaves' chain opens to.
 *
 * The escrow is the authority. This exists so the pay page can show, and hand to the wallet, the
 * exact figure `assert_settles` will hold the terms to, before any transaction is built. The four
 * global features are properties of the whole set; `labelBiased` and `emph` ride in each record.
 * A weight moved on one side and not the other fails `score.test.ts`, which carries the circuit's
 * own hand-worked vectors.
 */

import { LABEL_BIAS, type CandidateRecord } from "./sweep"
import { MAX_CANDIDATES, singleCurrency } from "./constants"

export const W_REPEATS = 160
export const W_LABEL = 140
export const W_IS_MAX = 120
export const W_PAIR_SUM = 400
export const W_ALL_SUM = 60
export const W_EMPH = 50

/** Most a repeat count contributes. */
export const REPEATS_CAP = 4

/** `invoice_escrow::MIN_MARGIN`: below this gap to the best different amount, the escrow refuses. */
export const MIN_MARGIN = 100

export interface Picked {
  amount: bigint
  /** ISO-4217 packed big-endian, as the record carries it: zero for a bare figure. */
  currency: number
  /** Score gap to the best DIFFERENT amount, in hundredths. */
  margin: number
}

/** Throws with the escrow's own words where it would refuse the set. */
export function pick(records: readonly CandidateRecord[], maxMinor: bigint): Picked {
  const count = records.length
  if (count === 0) throw new Error("body carries no currency figure")
  if (count > MAX_CANDIDATES) throw new Error("more candidates than the escrow scores")

  const minor = records.map((r) => r.minor)
  const first = minor.map((m, i) => minor.findIndex((n) => n === m) === i)
  const repeats = minor.map((m) => Math.min(REPEATS_CAP, minor.filter((n) => n === m).length))
  const largest = minor.reduce((a, b) => (b > a ? b : a), 0n)
  if (largest !== maxMinor) throw new Error("candidate list disagrees with the folded maximum")

  // Distinct OTHER amounts, per candidate.
  const othersTotal = minor.map((m) =>
    minor.reduce((sum, n, j) => (first[j] && n !== m ? sum + n : sum), 0n),
  )

  const scores = records.map((record, i) => {
    let pair = false
    for (let a = 0; a < count && !pair; a++) {
      if (!first[a] || minor[a] === minor[i]) continue
      for (let b = a + 1; b < count && !pair; b++) {
        if (!first[b] || minor[b] === minor[i]) continue
        pair = minor[a]! + minor[b]! === minor[i]
      }
    }
    return (
      W_REPEATS * repeats[i]! +
      W_LABEL * (record.labelBiased - LABEL_BIAS) +
      W_IS_MAX * (minor[i] === largest ? 1 : 0) +
      W_PAIR_SUM * (pair ? 1 : 0) +
      W_ALL_SUM * (othersTotal[i] === minor[i] ? 1 : 0) +
      W_EMPH * (record.emph ? 1 : 0)
    )
  })

  // Strictly greater, so an equal score leaves the earlier record standing.
  let bestAt = 0
  for (let i = 1; i < count; i++) if (scores[i]! > scores[bestAt]!) bestAt = i

  const winner = minor[bestAt]!
  let rival: number | null = null
  for (let i = 0; i < count; i++) {
    if (minor[i] !== winner && (rival === null || scores[i]! > rival)) rival = scores[i]!
  }

  return {
    amount: records[bestAt]!.minor,
    currency: records[bestAt]!.currency,
    margin: scores[bestAt]! - (rival ?? 0),
  }
}

/**
 * `invoice_escrow::score::settle_currency`: the figure's own mark, or for a bare figure the one
 * currency the whole document names. Throws where the escrow refuses.
 */
export function settleCurrency(picked: number, documentMask: number): number {
  const document = singleCurrency(documentMask)
  if (picked === 0 && document === 0)
    throw new Error("bare figure under no single document currency")
  return picked !== 0 ? picked : document
}

/** Every record with a bare currency stamped as `settleCurrency` would, where the mask allows. */
export function stampCurrency(
  records: readonly CandidateRecord[],
  documentMask: number,
): CandidateRecord[] {
  const document = singleCurrency(documentMask)
  return records.map((r) => (r.currency === 0 && document !== 0 ? { ...r, currency: document } : r))
}
