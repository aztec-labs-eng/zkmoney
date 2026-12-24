import type { MoveDirection, MoveQuote } from "../../../engine/moves/moveTransition"
import type { QueryEntry, QueryFactory } from "../../../engine/runtime/query"
import type { Service } from "../../../engine/runtime/service"
import { withHolding, withVaultSwap } from "./openMoves"
import type { MovePorts } from "./types"

/** How long a move's quote holds: the vault's rate and the conversion's price move. */
export const MOVE_QUOTE_STALE_MS = 30_000

export type MoveQuotes = (
  holdingId: string,
  direction: MoveDirection,
  amount: bigint,
) => QueryEntry<MoveQuote>

/** What a move of `amount` into or out of a holding costs and lands, priced on L1 by its rail. */
export function moveQuotes(query: QueryFactory, ports: Service<MovePorts>): MoveQuotes {
  const needs = { ports }
  return query<
    [holdingId: string, direction: MoveDirection, amount: bigint],
    MoveQuote,
    typeof needs
  >("moveQuote", {
    needs,
    load: (holdingId, direction, amount, _signal, { ports }) =>
      withHolding(ports, holdingId, async ({ routes }, holding) =>
        routes.quote(await routes.read(holding), direction, amount),
      ),
    stale: MOVE_QUOTE_STALE_MS,
  })
}

export type VaultSwapQuotes = (
  fromId: string,
  toId: string,
  amount: bigint,
) => QueryEntry<MoveQuote>

/** What a swap of `amount` of `fromId`'s token into `toId` costs and lands, as `moveQuotes`. */
export function vaultSwapQuotes(query: QueryFactory, ports: Service<MovePorts>): VaultSwapQuotes {
  const needs = { ports }
  return query<[fromId: string, toId: string, amount: bigint], MoveQuote, typeof needs>(
    "vaultSwapQuote",
    {
      needs,
      load: (fromId, toId, amount, _signal, { ports }) =>
        withVaultSwap(ports, fromId, toId, async ({ routes }, vaultSwaps, from, into) => {
          const [fromRoute, intoRoute] = await Promise.all([routes.read(from), routes.read(into)])
          return vaultSwaps.quote(fromRoute, intoRoute, amount)
        }),
      stale: MOVE_QUOTE_STALE_MS,
    },
  )
}
