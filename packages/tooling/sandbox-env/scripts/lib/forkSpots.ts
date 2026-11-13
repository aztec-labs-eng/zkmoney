/**
 * The fork spot rows' L1 checks, and each one's Chainlink feed frozen into a mock. The bring-up
 * etches a $1 ETH/USD stub over mainnet's proxy, and a fork's real feeds stop updating, so an
 * asset's price comes from a mock that copies its feed's answer before the etch. The mock reports
 * the current block's time, so it never reads stale.
 */
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { MockV3AggregatorAbi } from "@oxide/l1-contracts/abis/MockV3Aggregator.js"
import { parseAbi, zeroAddress, type Address, type Hex } from "viem"
import { deployMockFeed, type ForkSpot } from "./sandboxHoldings.js"

export const UNISWAP_V3_FACTORY: Address = "0x1F98431c8aD98523631AE4a59f267346ea31F984"
const factoryAbi = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
])

/** A Uniswap V3 pool a path swaps through. */
export interface Pool {
  from: Address
  to: Address
  fee: number
}

/** The pools `spot`'s path swaps through, from USDC. */
export const pathPools = (spot: ForkSpot, usdc: Address): Pool[] =>
  spot.path.map(({ fee, token }, i) => ({
    from: i === 0 ? usdc : (spot.path[i - 1].token as Address),
    to: token as Address,
    fee,
  }))

/** What the deploy read on L1 for a fork spot row. */
export interface ForkSpotRead {
  fork: boolean
  /** The row's feed holds the bring-up's stub code. */
  stub: boolean
  /** The path's pools the factory does not have. */
  missing: readonly Pool[]
}

/** Why the deploy leaves `spot` out, or undefined when it can deploy it. */
export function forkSpotRefusal(spot: ForkSpot, read: ForkSpotRead): string | undefined {
  if (!read.fork) return "it needs a mainnet fork; a plain sandbox's swap router is a placeholder"
  if (read.stub) {
    return `its feed ${spot.price.feed} is the bring-up's $1 stub, so it holds no Chainlink price`
  }
  if (read.missing.length) {
    const pools = read.missing.map(({ from, to, fee }) => `${from}/${to} at fee ${fee}`)
    return `the Uniswap V3 factory has no pool ${pools.join(", ")}`
  }
  return undefined
}

/**
 * A frozen feed for each fork row this L1 can deploy, by tag; the rest are logged and left out.
 * Runs before the etch, and `stubCode` is the etched stub's code.
 */
export async function freezeForkSpots(params: {
  client: ExtendedViemWalletClient
  fork: boolean
  usdc: Address
  stubCode: Hex
  spots: readonly ForkSpot[]
}): Promise<Map<string, Address>> {
  const { client, fork, usdc, stubCode } = params
  const frozen = new Map<string, Address>()
  for (const spot of params.spots) {
    const read = fork
      ? {
          fork,
          stub: (await client.getCode({ address: spot.price.feed })) === stubCode,
          missing: await missingPools(client, pathPools(spot, usdc)),
        }
      : { fork, stub: false, missing: [] }
    const refusal = forkSpotRefusal(spot, read)
    if (refusal) {
      console.log(`Skipping spot asset ${spot.tag}: ${refusal}`)
      continue
    }
    const feed = { address: spot.price.feed, abi: MockV3AggregatorAbi } as const
    const [, answer] = await client.readContract({ ...feed, functionName: "latestRoundData" })
    const decimals = await client.readContract({ ...feed, functionName: "decimals" })
    const mock = await deployMockFeed(client, answer, decimals)
    console.log(`Froze ${spot.tag}'s feed at ${answer} (${decimals} decimals) into ${mock}`)
    frozen.set(spot.tag, mock.toString() as Address)
  }
  return frozen
}

async function missingPools(
  client: ExtendedViemWalletClient,
  pools: readonly Pool[],
): Promise<Pool[]> {
  const missing: Pool[] = []
  for (const pool of pools) {
    const address = await client.readContract({
      address: UNISWAP_V3_FACTORY,
      abi: factoryAbi,
      functionName: "getPool",
      args: [pool.from, pool.to, pool.fee],
    })
    if (address === zeroAddress) missing.push(pool)
  }
  return missing
}
