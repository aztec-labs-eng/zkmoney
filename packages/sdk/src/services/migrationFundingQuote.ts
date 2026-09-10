import { MockV3AggregatorAbi, WithdrawalSubsidyManagerAbi } from "@oxide/l1-contracts"
import { type Address, type PublicClient } from "viem"

/**
 * Conservative live-source execution budget. The tip alone funds this ceiling; a subsidy is
 * additional relayer revenue, so a drained subsidy manager cannot strand the withdrawal.
 * Supported settlement is the portal's 18-decimal USD underlying, without a token conversion.
 */
export async function quoteLiveMigrationProcessorTip(
  client: PublicClient,
  manager: Address,
  portal: Address,
  executionGas = 1_000_000n,
): Promise<bigint> {
  const read = (functionName: "PORTAL" | "PRICE_FEED" | "TOKEN_DECIMALS") =>
    client.readContract({ address: manager, abi: WithdrawalSubsidyManagerAbi, functionName })
  const [boundPortal, feed, decimals, block, fees] = await Promise.all([
    read("PORTAL"),
    read("PRICE_FEED"),
    read("TOKEN_DECIMALS"),
    client.getBlock(),
    client.estimateFeesPerGas(),
  ])
  if (String(boundPortal).toLowerCase() !== portal.toLowerCase() || Number(decimals) !== 18) {
    throw new Error("Source execution quote does not match the portal's supported settlement asset")
  }
  const [[, answer, , updatedAt], feedDecimals] = await Promise.all([
    client.readContract({
      address: feed as Address,
      abi: MockV3AggregatorAbi,
      functionName: "latestRoundData",
    }),
    client.readContract({
      address: feed as Address,
      abi: MockV3AggregatorAbi,
      functionName: "decimals",
    }),
  ])
  if (
    answer <= 0n ||
    updatedAt > block.timestamp ||
    block.timestamp - updatedAt > 3600n ||
    feedDecimals > 36
  ) {
    throw new Error("A fresh source execution price is unavailable")
  }
  // Budget at least a 2 gwei priority allowance above twice the current base fee. This is a
  // wallet spending ceiling, not a copy of the operator's gas-price or subsidy calculation.
  const conservativePrice = (block.baseFeePerGas ?? 0n) * 2n + 2_000_000_000n
  const price = fees.maxFeePerGas > conservativePrice ? fees.maxFeePerGas : conservativePrice
  const scale = 10n ** BigInt(feedDecimals)
  return (executionGas * price * answer + scale - 1n) / scale
}
