import type { BalanceView } from "@obsidion/front-core/headless"

export type FigureState = "unknown" | "provisional" | "final"

export interface Figure {
  value: bigint | undefined
  state: FigureState
}

export type FigureSync = Pick<BalanceView, "syncing" | "readThisSession">

export const tokensSync = (
  view: Pick<BalanceView, "syncing" | "readTokens">,
  tokens: readonly string[],
): FigureSync => ({
  syncing: view.syncing,
  readThisSession: tokens.every((token) => view.readTokens.has(token.toLowerCase())),
})

export const UNKNOWN: Figure = { value: undefined, state: "unknown" }

export function selectFigure(value: bigint | undefined, sync: FigureSync): Figure {
  if (value === undefined || (sync.syncing && value === 0n)) return UNKNOWN
  return { value, state: !sync.syncing && sync.readThisSession ? "final" : "provisional" }
}

export function sumFigures(parts: readonly Figure[]): Figure {
  if (parts.length > 0 && parts.every((part) => part.value === undefined)) return UNKNOWN
  const value = parts.reduce((sum, part) => sum + (part.value ?? 0n), 0n)
  return { value, state: parts.every((part) => part.state === "final") ? "final" : "provisional" }
}
