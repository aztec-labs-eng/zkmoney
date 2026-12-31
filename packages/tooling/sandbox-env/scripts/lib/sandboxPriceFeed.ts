import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MockV3AggregatorAbi, MockV3AggregatorBytecode } from "@obsidion/l1-contracts/artifacts.js"

/** A stand-in for Chainlink's ETH/USD feed that answers $3,000 with 8 decimals. */
export async function deployMockPriceFeed(client: ExtendedViemWalletClient): Promise<EthAddress> {
  const { address } = await deployL1Contract(
    client,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, 3000_00000000n],
  )
  return address
}
