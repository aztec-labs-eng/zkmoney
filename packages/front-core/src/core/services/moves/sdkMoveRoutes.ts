import {
  buildMove,
  buildSend,
  findMoveDeposit,
  isWithdrawalSpent,
  quoteMove,
  quoteSend,
  readHoldingRoute,
  readTermsLimits,
  readTokenPrice,
  wrapsNative,
} from "@obsidion/sdk"
import type { EthUsdSource, HoldingRoute } from "@obsidion/sdk"
import { isAddressEqual } from "viem"
import type { Address, Hex } from "viem"
import type { HoldingFeature, MultiStepFeature, SpotFeature } from "@obsidion/core/oxide"
import { WalletError } from "../../../engine/errors"
import type { PriceSource } from "../../../engine/holdings"
import type { ReadyHolding } from "../holdings/listHoldings"
import { l1MoveReads, readOnce } from "./moveReads"
import type { MovesL1 } from "./moveReads"
import type { BuiltMove, MoveRoutes } from "./types"

export type { MovesL1 } from "./moveReads"

/** The sdk's route, with the executor feature its burns ride. */
export type SdkMoveRoute = HoldingRoute & { feature: MultiStepFeature }

/** The sdk's route module over `l1`, the `executor` rail; `eth` prices the relayer's tip. */
export function sdkMoveRoutes(l1: MovesL1, eth: EthUsdSource): MoveRoutes<SdkMoveRoute> {
  const usdPer = async (price: PriceSource | undefined) =>
    price
      ? (await readTokenPrice(l1, { kind: "feed", feed: price.feed as Hex, decimals: 18 }))
          .usdPerToken
      : 10n ** 18n
  // A route and whether a holding wraps the native token are facts fixed by the deployment: each
  // is read once per service, and read again only after a failed read.
  const bound = new Map<string, Promise<SdkMoveRoute>>()
  const native = new Map<string, Promise<boolean>>()
  const built = (
    route: SdkMoveRoute,
    move: ReturnType<typeof buildMove>,
    payee?: Address,
  ): BuiltMove => ({
    target: route.deployment.executor,
    executor: route.deployment.executor,
    calls: move.calls,
    payloadBytes: move.operation.userPayload.length,
    withdrawal: {
      multiStep: { feature: route.feature, operation: move.operation, ...(payee ? { payee } : {}) },
    },
  })
  return {
    ...l1MoveReads(l1),
    read: (holding, adapters) =>
      readOnce(bound, holding.featureId, async () => {
        const executor = onRail(holding)
        const chainId = BigInt(await l1.getChainId())
        const args = { chainId, executor, holding: asFeature(holding) }
        return { ...(await readHoldingRoute(l1, adapters, args)), feature: executor }
      }),
    quote: (route, direction, amount, options) =>
      quoteMove(l1, route, { direction, amount, eth, ...options }),
    build: (route, args) => built(route, buildMove(route, args)),
    wrapsNative: (holding) =>
      readOnce(native, holding.featureId, async () =>
        holding.kind === "spot"
          ? wrapsNative(l1, onRail(holding), holding.held.underlying as Hex)
          : false,
      ),
    quoteSend: (route, holding, send, amount) =>
      quoteSend(l1, route, route.feature, {
        source: asSpot(holding),
        target: { holding: asSpot(send.as), native: send.native },
        amount,
        recipient: send.recipient,
        eth,
      }),
    buildSend: (route, send, quote, args) =>
      built(
        route,
        buildSend(
          route.deployment,
          route.feature,
          {
            target: { holding: asSpot(send.as), native: send.native },
            recipient: send.recipient,
            minOut: quote.minOut,
            ...(quote.path ? { path: quote.path } : {}),
          },
          args,
        ),
        send.recipient,
      ),
    findDeposit: (route, args) => findMoveDeposit(l1, route.deployment, args),
    released: (route, direction, withdrawalId) =>
      isWithdrawalSpent(
        l1,
        { in: route.deployment.base, out: route.deployment.held }[direction].portal,
        withdrawalId,
      ),
    // The executor runs the route in the release itself.
    // The executor runs the route in its release.
    outcome: async () => ({ kind: "ran" as const }),
    owns: (route, burn) => !burn.escrow && isAddressEqual(route.deployment.executor, burn.executor),
    limits: (route) => readTermsLimits(route),
    assetsOf: (route, amount) => route.terms.reader.convertToAssets(amount),
    usdPerAsset: (holding) =>
      usdPer(holding.kind === "spot" ? holding.display?.price : holding.baseHolding?.price),
  }
}

/** The holding's executor; a `WalletError` on another rail's holding. */
function onRail(holding: ReadyHolding): MultiStepFeature {
  if (holding.rail !== "executor") {
    throw new WalletError("holding.noRoute", `${holding.featureId} is on the ${holding.rail} rail`)
  }
  return holding.executor
}

function asFeature(holding: ReadyHolding): HoldingFeature {
  if (holding.kind === "spot") return asSpot(holding)
  const { featureId, conversion, base, held, terms, rail } = holding
  return { id: featureId, kind: "yield", conversion, base, held, terms, rail }
}

function asSpot(holding: ReadyHolding): SpotFeature {
  if (holding.kind !== "spot") throw new WalletError("holding.noRoute", holding.featureId)
  const { featureId, conversion, base, held, feed, pair, rail } = holding
  return {
    id: featureId,
    kind: "spot",
    conversion,
    base,
    held,
    pair,
    rail,
    ...(feed === undefined ? {} : { feed }),
  }
}
