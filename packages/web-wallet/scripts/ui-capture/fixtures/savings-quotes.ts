import * as actual from "@obsidion/front-core"
import { savingsFixture, savingsLimits, savingsQuote } from "./savings-seed"
export * from "@obsidion/front-core"

type Key = [holdingId: string, direction: actual.MoveDirection, amount: bigint]

/** A move's quote from the savings fixture: the demo builds no account to price one on L1. */
export const moveQuotes: typeof actual.moveQuotes = (query, ports) =>
  savingsFixture()
    ? query<Key, actual.MoveQuote>("moveQuote", {
        load: async (holdingId, direction, amount) => savingsQuote(direction, amount, holdingId),
        stale: actual.MOVE_QUOTE_STALE_MS,
      })
    : actual.moveQuotes(query, ports)

/** Each holding's limits from the savings fixture, for the same reason. */
export const holdingLimits: typeof actual.holdingLimits = (query, ports) =>
  savingsFixture()
    ? query<[holdingId: string], actual.MoveLimits>("holdingLimits", {
        load: async (holdingId) => savingsLimits(holdingId),
        stale: actual.HOLDING_LIMITS_STALE_MS,
      })
    : actual.holdingLimits(query, ports)
