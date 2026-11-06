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
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { erc20Abi } from "viem"
import type { Hex, PublicClient } from "viem"
import type { HoldingFeature, SpotFeature } from "@obsidion/core/oxide"
import { WalletError } from "../../../engine/errors"
import type { PriceSource } from "../../../engine/holdings"
import type { ReadyHolding } from "../holdings/listHoldings"
import { findBlockAtTime } from "../../../oxide/deploymentScanRange"
import type { MoveRoutes } from "./types"

export type MovesL1 = Pick<
  PublicClient,
  | "readContract"
  | "getBlock"
  | "getBlockNumber"
  | "getChainId"
  | "getContractEvents"
  | "estimateMaxPriorityFeePerGas"
  | "simulateBlocks"
>

/** The sdk's route module over `l1`; `eth` prices the relayer's tip. */
export function sdkMoveRoutes(l1: MovesL1, eth: EthUsdSource): MoveRoutes {
  const usdPer = async (price: PriceSource | undefined) =>
    price
      ? (await readTokenPrice(l1, { kind: "feed", feed: price.feed as Hex, decimals: 18 }))
          .usdPerToken
      : 10n ** 18n
  // A route, a token's symbol and decimals, and whether a holding wraps the native token are facts
  // fixed by the deployment: each is read once per service, and read again only after a failed read.
  const bound = new Map<string, Promise<HoldingRoute>>()
  const tokens = new Map<string, Promise<{ symbol: string; decimals: number }>>()
  const native = new Map<string, Promise<boolean>>()
  const once = <T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => {
    let value = cache.get(key)
    if (!value) {
      value = read()
      cache.set(key, value)
      value.catch(() => cache.delete(key))
    }
    return value
  }
  return {
    read: (holding, adapters) =>
      once(bound, holding.featureId, async () => {
        const chainId = BigInt(await l1.getChainId())
        const args = { chainId, executor: holding.executor, holding: asFeature(holding) }
        return readHoldingRoute(l1, adapters, args)
      }),
    quote: (route, direction, amount, options) =>
      quoteMove(l1, route, { direction, amount, eth, ...options }),
    build: (route, args) => buildMove(route, args),
    wrapsNative: (holding) =>
      once(native, holding.featureId, async () =>
        holding.kind === "spot"
          ? wrapsNative(l1, holding.executor, holding.held.underlying as Hex)
          : false,
      ),
    quoteSend: (route, holding, send, amount) =>
      quoteSend(l1, route, holding.executor, {
        source: asSpot(holding),
        target: { holding: asSpot(send.as), native: send.native },
        amount,
        recipient: send.recipient,
        eth,
      }),
    buildSend: (route, send, quote, args) =>
      buildSend(
        route.deployment,
        send.as.executor,
        {
          target: { holding: asSpot(send.as), native: send.native },
          recipient: send.recipient,
          minOut: quote.minOut,
          ...(quote.path ? { path: quote.path } : {}),
        },
        args,
      ),
    findDeposit: (route, args) => findMoveDeposit(l1, route.deployment, args),
    released: (route, direction, withdrawalId) =>
      isWithdrawalSpent(
        l1 as PublicClient,
        { in: route.deployment.base, out: route.deployment.held }[direction].portal,
        withdrawalId,
      ),
    limits: (route) => readTermsLimits(route),
    assetsOf: (route, amount) => route.terms.reader.convertToAssets(amount),
    usdPerAsset: (holding) =>
      usdPer(holding.kind === "spot" ? holding.display?.price : holding.baseHolding?.price),
    token: (address) =>
      once(tokens, address.toLowerCase(), async () => {
        const read = <F extends "symbol" | "decimals">(functionName: F) =>
          l1.readContract({ address, abi: erc20Abi, functionName })
        const [symbol, decimals] = await Promise.all([read("symbol"), read("decimals")])
        return { symbol, decimals }
      }),
    commitment: async (secret, recipient) =>
      (await computeRecipientCommitment(secret, recipient)).toString() as Hex,
    head: () => l1.getBlockNumber(),
    async blockAt(timeMs) {
      const head = await l1.getBlockNumber()
      return (await findBlockAtTime(l1, Math.floor(timeMs / 1000), head)) ?? head
    },
  }
}

function asFeature(holding: ReadyHolding): HoldingFeature {
  if (holding.kind === "spot") return asSpot(holding)
  const { featureId, conversion, base, held, terms } = holding
  return { id: featureId, kind: "yield", conversion, base, held, terms }
}

function asSpot(holding: ReadyHolding): SpotFeature {
  if (holding.kind !== "spot") throw new WalletError("holding.noRoute", holding.featureId)
  const { featureId, conversion, base, held, feed, pair } = holding
  return {
    id: featureId,
    kind: "spot",
    conversion,
    base,
    held,
    pair,
    ...(feed === undefined ? {} : { feed }),
  }
}
