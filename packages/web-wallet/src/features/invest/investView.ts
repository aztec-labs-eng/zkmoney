import type { HoldingsRegistry, SpotHolding } from "@obsidion/front-core/holdings"

/** Whether the registry shows a spot holding: what shows the Invest tab. */
export const investShown = (registry: HoldingsRegistry<SpotHolding> | undefined): boolean =>
  !!registry?.holdings.length
