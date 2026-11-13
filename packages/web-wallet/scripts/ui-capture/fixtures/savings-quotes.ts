import * as actual from "@obsidion/front-core"
import { savingsFixture, savingsQuote } from "./savings-seed"
export * from "@obsidion/front-core"

type Key = [holdingId: string, direction: actual.MoveDirection, amount: bigint]

/** A move's quote from the savings fixture: the demo builds no account to price one on L1. */
export const moveQuotes: typeof actual.moveQuotes = (query, ports) =>
  savingsFixture()
    ? query<Key, actual.MoveQuote>("moveQuote", {
        load: async (holdingId, direction, amount) => savingsQuote(holdingId, direction, amount),
        stale: actual.MOVE_QUOTE_STALE_MS,
      })
    : actual.moveQuotes(query, ports)
