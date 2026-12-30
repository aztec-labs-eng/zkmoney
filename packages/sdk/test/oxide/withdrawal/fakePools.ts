/** A client whose pools pay fixed prices, for the quotes that simulate a `MultiStepExecutor` route. */
import { ETH_USD_FEED_DECIMALS } from "@obsidion/app-client/eth_usd_price_feed.js"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  decodeFunctionData,
  getAddress,
  hexToBytes,
  isAddressEqual,
  parseGwei,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem"
import { mappingSlot } from "../../../src/oxide/tip/balanceSlot.js"
import { withMulticall } from "../../utils/withMulticall.js"

const NOW = 1_800_000_000n
const BALANCE_SLOT = 3n
export const FEED = getAddress(`0x${"fe".padStart(40, "0")}`)

/** The pools' prices: DAI converts to a stablecoin at par, and Uniswap pays ETH at USD 2,000. */
export const usdcFor = (dai: bigint) => dai / 10n ** 12n
export const ethFor = (usdc: bigint) => usdc * 5n * 10n ** 8n

/**
 * An ETH/USD feed, adapters that pay at the pools' prices, and an executor whose simulated release
 * runs unless it `reverts`.
 */
export function fakePools(
  adapters: { uniswapV3: Address },
  { reverts = false }: { reverts?: boolean } = {},
) {
  /** The transfers each simulated release carried. */
  const simulated: { amount: bigint; recipient: string }[][] = []
  const readContract = async ({
    address: target,
    functionName,
    args = [],
    stateOverride,
  }: {
    address: Address
    functionName: string
    args?: readonly unknown[]
    stateOverride?: StateOverride
  }) => {
    switch (functionName) {
      case "latestRoundData":
        return [0n, 2_000n * 10n ** ETH_USD_FEED_DECIMALS, 0n, NOW, 0n]
      case "decimals":
        return isAddressEqual(target, FEED) ? 8 : 18
      case "balanceOf": {
        const wanted = mappingSlot(args[0] as Address, BALANCE_SLOT)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      }
      default:
        throw new Error(`unexpected read ${functionName} on ${target}`)
    }
  }
  const simulateBlocks = async ({
    blocks: [block],
  }: {
    blocks: [{ stateOverrides: StateOverride; calls: { to: Address; data: Hex }[] }]
  }) => {
    // A step quote reads the payout's balance around the adapter's call.
    if (block.calls.length === 3) {
      const amountIn = BigInt(block.stateOverrides[0]!.stateDiff![0]!.value)
      const sellsUsdc = isAddressEqual(block.calls[1]!.to, adapters.uniswapV3)
      const out = sellsUsdc ? ethFor(amountIn) : usdcFor(amountIn)
      return [
        {
          calls: [
            { status: "success", result: 0n },
            { status: "success" },
            { status: "success", result: out },
          ],
        },
      ]
    }
    const { args } = decodeFunctionData({ abi: MultiStepExecutorAbi, data: block.calls[0]!.data })
    if (args.length !== 4) throw new Error("not the executor's execute")
    simulated.push([...decodeMultiStepPayload(Buffer.from(hexToBytes(args[2]))).transfers])
    return [
      {
        calls: [
          reverts
            ? { status: "failure", error: new Error("WethAdapter__TransferFailed") }
            : { status: "success", gasUsed: 400_000n },
        ],
      },
    ]
  }
  const client = withMulticall({
    getChainId: async () => 1,
    readContract,
    simulateBlocks,
    getBlock: async () => ({ number: 7n, baseFeePerGas: parseGwei("10"), timestamp: NOW }),
    estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
  }) as unknown as PublicClient
  return { client, simulated }
}
