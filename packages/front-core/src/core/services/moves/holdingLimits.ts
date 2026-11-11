import type { MoveLimits } from "../../../engine/moveTransition"
import type { QueryEntry, QueryFactory } from "../../../engine/query"
import type { Service } from "../../../engine/service"
import { withHolding } from "./openMoves"
import type { MovePorts } from "./types"

/** How long a holding's limits hold: a vault's room and free funds move with every block. */
export const HOLDING_LIMITS_STALE_MS = 30_000

export type HoldingLimits = (holdingId: string) => QueryEntry<MoveLimits>

/**
 * What a holding's terms take now, read on L1 by its rail, so a move is refused before its burn.
 * A move already burned reads them through the settle pass.
 */
export function holdingLimits(query: QueryFactory, ports: Service<MovePorts>): HoldingLimits {
  return query<[holdingId: string], MoveLimits>("holdingLimits", {
    load: async (holdingId, signal) =>
      withHolding(await ports.ready(signal), holdingId, async ({ routes }, holding) =>
        routes.limits(await routes.read(holding)),
      ),
    poll: HOLDING_LIMITS_STALE_MS,
    stale: HOLDING_LIMITS_STALE_MS,
  })
}
