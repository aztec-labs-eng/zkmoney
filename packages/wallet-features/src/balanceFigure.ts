import type { BalanceView } from "@obsidion/front-core/headless"

/**
 * How far a figure can be trusted. `unknown` shows a placeholder, `provisional` a shimmering number
 * that may still change, and `final` a solid number.
 */
export type FigureState = "unknown" | "provisional" | "final"

/** A figure and how far it can be trusted. `value` is undefined exactly when the state is unknown. */
export interface Figure {
  value: bigint | undefined
  state: FigureState
  /** Unknown only because the boot sync has found nothing yet: a sum counts it as zero. */
  nothingYet?: true
}

/** What a figure read from the account's balances can be trusted for: the boot sync and the reads. */
export type FigureSync = Pick<BalanceView, "syncing" | "readThisSession">

/** A figure not known yet. */
export const UNKNOWN: Figure = { value: undefined, state: "unknown" }

const NOTHING_YET: Figure = { value: undefined, state: "unknown", nothingYet: true }

/**
 * A figure read from the account's balances. A zero read while the boot sync runs means only that
 * nothing is found yet, so it stays unknown. Any other figure may still rise until a read from this
 * session lands after the sync, and is final from then.
 */
export function selectFigure(value: bigint | undefined, sync: FigureSync): Figure {
  if (value === undefined) return UNKNOWN
  if (sync.syncing && value === 0n) return NOTHING_YET
  return { value, state: !sync.syncing && sync.readThisSession ? "final" : "provisional" }
}

/**
 * The sum of `parts`, final once every part is. A part the boot sync has found nothing in yet counts
 * as zero, and the sum stays unknown only while every part is like it. Any other unknown part leaves
 * the sum unknown.
 */
export function sumFigures(parts: readonly Figure[]): Figure {
  let value: bigint | undefined
  for (const part of parts) {
    if (part.nothingYet) continue
    if (part.value === undefined) return UNKNOWN
    value = (value ?? 0n) + part.value
  }
  if (value === undefined) return parts.length > 0 ? NOTHING_YET : { value: 0n, state: "final" }
  return { value, state: parts.every((part) => part.state === "final") ? "final" : "provisional" }
}
