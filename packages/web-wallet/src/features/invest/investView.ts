import type { PositionsRegistry } from "@obsidion/front-core"
import type { PositionHoldings } from "@obsidion/front-core/positions"

/** Whether the registry shows a token position: what shows the Invest tab. */
export const investShown = (registry: PositionsRegistry | undefined): boolean =>
  !!registry?.positions.some((position) => position.kind === "token")

export const investHoldings = (holdings: PositionHoldings) => holdings.tokens
