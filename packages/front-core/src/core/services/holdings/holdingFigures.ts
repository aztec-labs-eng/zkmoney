import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import type { Holding } from "@obsidion/core/oxide"
import { RATE_WINDOW_BLOCKS, yearlyRate } from "@obsidion/core/savingsRate"
import { ContractFunctionZeroDataError, erc20Abi, erc4626Abi } from "viem"
import type { Address, BaseError, PublicClient } from "viem"
import type { QueryEntry, QueryFactory } from "../../../engine/runtime/query"
import { makeLimiter } from "../../../utils/makeLimiter"
import { rescale } from "../../../utils/rescale"

export type HoldingsL1 = Pick<PublicClient, "readContract" | "getBlockNumber">

export interface HoldingPrice {
  sharePrice: bigint
  shareDecimals: number
  shareSymbol: string
  assetDecimals: number
  assetSymbol: string
  rate?: bigint
  readAt: number
}

export const HOLDING_PRICE_EVERY_MS = 60_000
const HOLDINGS_AT_ONCE = 3
export const holdingValue = (shares: bigint, price: HoldingPrice): bigint =>
  (shares * price.sharePrice) / 10n ** BigInt(price.shareDecimals)

export const holdingUsd = (shares: bigint, price: HoldingPrice): bigint =>
  assetUsd(holdingValue(shares, price), price)

export const assetUsd = (assets: bigint, price: Pick<HoldingPrice, "assetDecimals">): bigint =>
  rescale(assets, price.assetDecimals, DEFAULT_DECIMALS)

const unborn = (err: unknown) =>
  !!(err as Partial<BaseError>).walk?.((e) => e instanceof ContractFunctionZeroDataError)

export function holdingPrices(
  query: QueryFactory,
  l1: () => HoldingsL1,
  now: () => number,
): (holding: Pick<Holding, "held">) => QueryEntry<HoldingPrice> {
  const limit = makeLimiter(HOLDINGS_AT_ONCE)
  const head = query<[], bigint>("holdingsHead", {
    load: () => l1().getBlockNumber({ cacheTime: 0 }),
    stale: HOLDING_PRICE_EVERY_MS / 2,
  })()
  const decimalsOf = (token: Address) =>
    l1().readContract({ address: token, abi: erc20Abi, functionName: "decimals" })
  const symbolOf = (token: Address) =>
    l1().readContract({ address: token, abi: erc20Abi, functionName: "symbol" })
  const units = query<
    [vault: string],
    [shareDecimals: number, shareSymbol: string, assetDecimals: number, assetSymbol: string]
  >("holdingUnits", {
    load: async (vault) => {
      const [shareDecimals, shareSymbol, [assetDecimals, assetSymbol]] = await Promise.all([
        decimalsOf(vault as Address),
        symbolOf(vault as Address),
        l1()
          .readContract({ address: vault as Address, abi: erc4626Abi, functionName: "asset" })
          .then((asset) => Promise.all([decimalsOf(asset), symbolOf(asset)])),
      ])
      return [shareDecimals, shareSymbol, assetDecimals, assetSymbol]
    },
  })
  const price = query<[vault: string], HoldingPrice>("holdingPrice", {
    load: (vault, signal) =>
      limit(async () => {
        const [at, [shareDecimals, shareSymbol, assetDecimals, assetSymbol]] = await Promise.all([
          head.read(signal),
          units(vault).read(signal),
        ])
        const unit = 10n ** BigInt(shareDecimals)
        const priceAt = (blockNumber?: bigint) =>
          l1().readContract({
            address: vault as Address,
            abi: erc4626Abi,
            functionName: "convertToAssets",
            args: [unit],
            ...(blockNumber === undefined ? {} : { blockNumber }),
          })
        const [sharePrice, then] = await Promise.all([
          priceAt(),
          at > RATE_WINDOW_BLOCKS
            ? bestEffort(
                "holding.rateUnread",
                priceAt(at - RATE_WINDOW_BLOCKS).catch((err: unknown) => {
                  if (unborn(err)) return undefined
                  throw err
                }),
              )
            : undefined,
        ])
        return {
          sharePrice,
          shareDecimals,
          shareSymbol,
          assetDecimals,
          assetSymbol,
          ...(then !== undefined && then > 0n ? { rate: yearlyRate(sharePrice, then) } : {}),
          readAt: now(),
        }
      }),
    poll: HOLDING_PRICE_EVERY_MS,
  })
  return (holding) => price(holding.held.underlying)
}
