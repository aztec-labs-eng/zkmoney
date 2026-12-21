// A spot asset's trades run on the `executor` rail as a vault's moves do: a buy is a move in from
// the asset's base, a sale a move out to it. The route swaps where a vault's deposits or redeems,
// so a run is read from its deposit alone. A sale deposits into the base's portal, as a vault's move
// out on that base does: `replayMoves` asks a port only of the burns from its own holdings' bridges.
import type { OxideBridge, SpotHolding } from "@obsidion/core/oxide"
import {
  encodeWithdrawalMemo,
  quoteMove,
  readSpotRoute,
  spotTipToken,
  type TradedSpotHolding,
} from "@obsidion/sdk"
import { zeroHash, type Address } from "viem"
import type { MoveQuote } from "./moveTransition"
import {
  executorRoutes,
  releasedFunds,
  type ExecutorRoute,
  type ExecutorRoutesDeps,
} from "../../core/services/moves/executorRoutes"
import type { MoveRoutes } from "../../core/services/moves/types"

/** A traded spot asset as the executor rail serves it: moved to and from its trade's base. */
export type SpotRailHolding = TradedSpotHolding & { rail: "executor"; base: OxideBridge }

/** `holding` on the executor rail; undefined for an asset the profile names no trade for. */
export const spotRailHolding = (holding: SpotHolding): SpotRailHolding | undefined =>
  holding.trade && { ...holding, trade: holding.trade, rail: "executor", base: holding.trade.base }

export interface SpotRoute extends ExecutorRoute {
  spot: SpotRailHolding
}

const SIZING_MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: zeroHash } })

/** The executor rail's port for spot assets over `deps.l1`. */
export function spotRoutes(
  deps: ExecutorRoutesDeps,
): MoveRoutes<SpotRailHolding, SpotRoute, MoveQuote> {
  const { l1 } = deps
  const { vaultSwap, ...vaults } = executorRoutes(deps)
  return {
    ...vaults,
    trade: true,

    read: async (holding) => {
      const route = await readSpotRoute(l1, holding)
      const { base, held } = route.deployment
      return {
        base,
        held: { portal: held.portal, token: held.token },
        holding: route,
        executor: holding.trade.executor,
        spot: holding,
      }
    },

    // The swap's floor is the trade's own slippage, so the quote adds no buffer to it.
    quote: async (route, direction, amount) => {
      const tipToken = spotTipToken(route.spot, direction, deps.eth)
      const quote = await quoteMove(l1, route.holding, {
        direction,
        amount,
        bufferBps: 0n,
        eth: deps.eth,
        recoveryMemo: SIZING_MEMO,
        ...(tipToken ? { tipToken } : {}),
      })
      return {
        routed: quote.routed,
        relayerTip: quote.relayerTip,
        conversionOut: quote.conversionOut,
        conversionMinOut: quote.conversionMinOut,
        expectedOut: quote.expectedOut,
        minOut: quote.minOut,
        withdrawalFee: 0n,
      }
    },

    // A price moves between review and send. While the swap still clears the floor the person
    // reviewed, the burn takes the higher of that floor and the fresh quote's own: they get at
    // least what the review showed, and a better price never leaves more than the slippage open.
    requote: (reviewed, fresh) =>
      fresh.conversionOut < reviewed.conversionMinOut
        ? undefined
        : {
            ...fresh,
            conversionMinOut:
              fresh.conversionMinOut > reviewed.conversionMinOut
                ? fresh.conversionMinOut
                : reviewed.conversionMinOut,
          },

    outcome: (route, move, _range, signal) => {
      const funds = {
        executor: route.executor.address as Address,
        withdrawalId: move.withdrawalId,
        release: move.release,
        source: move.direction === "in" ? route.base : route.held,
        deposit: { portal: move.destination, recipientCommitment: move.recipientCommitment },
      }
      return releasedFunds(l1, funds, signal)
    },

    assetsOf: async (_route, amount) => amount,
  }
}
