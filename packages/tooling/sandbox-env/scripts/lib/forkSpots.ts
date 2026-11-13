/**
 * The fork spot rows' L1 checks, and each one's Chainlink feed frozen into a mock. The bring-up
 * etches a $1 ETH/USD stub over mainnet's proxy, and a fork's real feeds stop updating, so an
 * asset's price comes from a mock that copies its feed's answer before the etch. The mock reports
 * the current block's time, so it never reads stale.
 */
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { MockV3AggregatorAbi } from "@oxide/l1-contracts/abis/MockV3Aggregator.js"
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import { FEED_DECIMALS, type ForkSpot } from "./sandboxHoldings.js"

const UNISWAP_V3_FACTORY: Address = "0x1F98431c8aD98523631AE4a59f267346ea31F984"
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
  /** Another bridge of the deployment holds the row's token. */
  bridged: boolean
  /** The row's feed holds the bring-up's stub code. */
  stub: boolean
  /** The feed's answer; undefined where it answers no `latestRoundData`. */
  feed?: { decimals: number; answer: bigint }
  /** The path's pools the factory does not have. */
  missing: readonly Pool[]
}

/** Why the deploy leaves `spot` out, or undefined when it can deploy it. */
export function forkSpotRefusal(spot: ForkSpot, read: ForkSpotRead): string | undefined {
  const { feed } = spot.price
  if (!read.fork) return "it needs a mainnet fork; a plain sandbox's swap router is a placeholder"
  if (read.bridged) return `another bridge holds ${spot.token.address}, and a token has one portal`
  if (read.stub) return `its feed ${feed} is the bring-up's $1 stub, so it holds no Chainlink price`
  if (!read.feed) return `its feed ${feed} answers no latestRoundData`
  if (read.feed.decimals !== FEED_DECIMALS) {
    return `its feed ${feed} answers in ${read.feed.decimals} decimals, not ${FEED_DECIMALS}`
  }
  if (read.feed.answer <= 0n) return `its feed ${feed} answers ${read.feed.answer}`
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
  /** The tokens the deployment's other bridges hold. */
  bridged: readonly Address[]
  spots: readonly ForkSpot[]
  /** Deploys a mock feed answering `answer` in `decimals`. */
  deployFeed: (answer: bigint, decimals: number) => Promise<Address>
}): Promise<Map<string, Address>> {
  const { client, fork, usdc, stubCode } = params
  const bridged = new Set(params.bridged.map((token) => token.toLowerCase()))
  const frozen = new Map<string, Address>()
  for (const spot of params.spots) {
    const read = fork
      ? await readForkSpot(client, spot, { usdc, stubCode, bridged })
      : { fork, bridged: false, stub: false, missing: [] }
    const refusal = forkSpotRefusal(spot, read)
    if (refusal || !read.feed) {
      console.log(`Skipping spot asset ${spot.tag}: ${refusal}`)
      continue
    }
    const { decimals, answer } = read.feed
    const mock = await params.deployFeed(answer, decimals)
    console.log(`Froze ${spot.tag}'s feed at ${answer} (${decimals} decimals) into ${mock}`)
    frozen.set(spot.tag, mock)
  }
  return frozen
}

async function readForkSpot(
  client: ExtendedViemWalletClient,
  spot: ForkSpot,
  l1: { usdc: Address; stubCode: Hex; bridged: ReadonlySet<string> },
): Promise<ForkSpotRead> {
  const feed = { address: spot.price.feed, abi: MockV3AggregatorAbi } as const
  const answers = async () => ({
    decimals: await client.readContract({ ...feed, functionName: "decimals" }),
    answer: (await client.readContract({ ...feed, functionName: "latestRoundData" }))[1],
  })
  return {
    fork: true,
    bridged: l1.bridged.has(spot.token.address.toLowerCase()),
    stub: (await client.getCode({ address: feed.address })) === l1.stubCode,
    feed: await answers().catch(unanswered),
    missing: await missingPools(client, pathPools(spot, l1.usdc)),
  }
}

/** No feed: an address without code, or a contract that is none, such as a token pasted as one. */
function unanswered(cause: unknown): undefined {
  const silent = (e: unknown) =>
    e instanceof ContractFunctionZeroDataError || e instanceof ContractFunctionRevertedError
  if (cause instanceof BaseError && cause.walk(silent)) return undefined
  throw cause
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
