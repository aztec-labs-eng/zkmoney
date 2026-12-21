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
}

/** What a figure read from the account's balances can be trusted for: the boot sync and the reads. */
export type FigureSync = Pick<BalanceView, "syncing" | "readThisSession">

/** How far a figure made of `tokens`' balances is read: this session once each of them is. */
export const tokensSync = (
  view: Pick<BalanceView, "syncing" | "readTokens">,
  tokens: readonly string[],
): FigureSync => ({
  syncing: view.syncing,
  readThisSession: tokens.every((token) => view.readTokens.has(token.toLowerCase())),
})

/** A figure not known yet. */
export const UNKNOWN: Figure = { value: undefined, state: "unknown" }

/**
 * A figure read from the account's balances. A zero read while the boot sync runs means only that
 * nothing is found yet, so it stays unknown. Any other figure may still rise until a read from this
 * session lands after the sync, and is final from then.
 */
export function selectFigure(value: bigint | undefined, sync: FigureSync): Figure {
  if (value === undefined || (sync.syncing && value === 0n)) return UNKNOWN
  return { value, state: !sync.syncing && sync.readThisSession ? "final" : "provisional" }
}

/**
 * The sum of the known `parts`, final once every part is. An unknown part counts as zero and leaves
 * the sum provisional, so the sum is unknown only while every part is.
 */
export function sumFigures(parts: readonly Figure[]): Figure {
  if (parts.length > 0 && parts.every((part) => part.value === undefined)) return UNKNOWN
  const value = parts.reduce((sum, part) => sum + (part.value ?? 0n), 0n)
  return { value, state: parts.every((part) => part.state === "final") ? "final" : "provisional" }
}
