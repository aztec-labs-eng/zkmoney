/**
 * Oxide's gold feature: a bridge of tokenized gold, such as XAUt, and the `GoldUsdPrice` that values its token in
 * USD. The contract reads a Chainlink XAU/USD feed and refuses a stale answer, so every read here can throw.
 */
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { GoldUsdPriceAbi } from "@oxide/l1-contracts/abis/GoldUsdPrice.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import type { Address, PublicClient } from "viem"
import type { RelayerTipEstimate } from "./l1OperationQuote.js"
import { readTipPrices, tipQuote, withTipMargin, type TipTokenPrice } from "./tipQuote.js"

/** One whole gold token's USD price. */
export interface GoldUsdPriceRead {
  /** USD per whole token, 18 decimals. */
  usdPerToken: bigint
  /** When the feed last answered, in seconds. */
  updatedAt: bigint
}

type Reader = Pick<PublicClient, "readContract">

export async function readGoldUsdPrice(client: Reader, price: Address): Promise<GoldUsdPriceRead> {
  const [usdPerToken, updatedAt] = await client.readContract({
    address: price,
    abi: GoldUsdPriceAbi,
    functionName: "usdPerToken",
  })
  return { usdPerToken, updatedAt }
}

/** The Portal a `GoldUsdPrice` prices the underlying of. Immutable. */
export async function readGoldPricePortal(client: Reader, price: Address): Promise<Address> {
  return client.readContract({ address: price, abi: GoldUsdPriceAbi, functionName: "PORTAL" })
}

/** How a tip paid in gold is valued: at its `GoldUsdPrice`, as a relayer configured with that price values it. */
export function goldTipToken(price: Address, decimals: number): TipTokenPrice {
  return { kind: "usdPrice", contract: price, decimals }
}

/** `IExecutor.Flow.Withdrawal`. */
const WITHDRAWAL_FLOW = 0

/**
 * The gold tip a plain withdrawal's release offers: the relayer's floor for the release's modeled gas, with the
 * wallet's margin. A gold bridge's withdrawal subsidy prices gold at one USD, so it is never funded, and the tip pays
 * the whole release.
 */
export async function quoteGoldReleaseTip(
  client: Pick<PublicClient, "getBlock" | "estimateMaxPriorityFeePerGas" | "readContract">,
  args: {
    /** The gold bridge's withdrawal subsidy: its ETH/USD feed and its modeled release gas. */
    withdrawalSubsidy: Address
    price: Address
    decimals: number
  },
): Promise<RelayerTipEstimate> {
  const subsidy = { address: args.withdrawalSubsidy, abi: PlainWithdrawalSubsidyAbi } as const
  const [block, feed, gasUsed, feeValues] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client.readContract({ ...subsidy, functionName: "PRICE_FEED" }),
    client.readContract({ ...subsidy, functionName: "modeledTxGas", args: [WITHDRAWAL_FLOW] }),
    estimateL1OperationFeeValues(client),
  ])
  const prices = await readTipPrices(client, {
    eth: { feed },
    token: goldTipToken(args.price, args.decimals),
  })
  // The relayer covers the two gas-cost words of the executor call, as oxide's quote does.
  const minPayout = tipQuote(prices, {
    gasToCover: gasUsed + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
  })
  return {
    relayerTip: withTipMargin(minPayout),
    minPayout,
    gasUsed,
    maxFeePerGas: feeValues.maxFeePerGas,
    usdPerEth: prices.usdPerEth,
    baseFee: block.baseFeePerGas ?? 0n,
    priorityFee: feeValues.maxPriorityFeePerGas,
  }
}
