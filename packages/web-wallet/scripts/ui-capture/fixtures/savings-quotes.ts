import * as actual from "@obsidion/front-core/headless"
import {
  savingsFixture,
  savingsQuote,
  savingsVaultSwapQuote,
  savingsVaultSwapTargets,
} from "./savings-seed"
export * from "@obsidion/front-core/headless"

type Key = [holdingId: string, direction: actual.MoveDirection, amount: bigint]

export const moveQuotes: typeof actual.moveQuotes = (query, ports) =>
  savingsFixture()
    ? query<Key, actual.MoveQuote>("moveQuote", {
        load: async (holdingId, direction, amount) => savingsQuote(holdingId, direction, amount),
        stale: actual.MOVE_QUOTE_STALE_MS,
      })
    : actual.moveQuotes(query, ports)

export const vaultSwapQuotes: typeof actual.vaultSwapQuotes = (query, ports) =>
  savingsFixture()
    ? query<[fromId: string, toId: string, amount: bigint], actual.MoveQuote>("vaultSwapQuote", {
        load: async (fromId, toId, amount) => savingsVaultSwapQuote(fromId, toId, amount),
        stale: actual.MOVE_QUOTE_STALE_MS,
      })
    : actual.vaultSwapQuotes(query, ports)

export const vaultSwapTargets: typeof actual.vaultSwapTargets = (rails) => {
  const fixture = savingsFixture()
  return fixture ? savingsVaultSwapTargets(fixture) : actual.vaultSwapTargets(rails)
}
