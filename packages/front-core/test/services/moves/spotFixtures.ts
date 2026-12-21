// A traded spot asset on the fake L1: its bridge stands at the fake's vault portal, so the fake
// executor's runs deposit into it, and its trade swaps through a LitePSM the fake client answers.
import { getAddress, type Address, type PublicClient } from "viem"
import {
  spotRoutes,
  type SpotRailHolding,
  type SpotRoute,
} from "../../../src/engine/moves/spotRoutes"
import type { MoveRoutes } from "../../../src/core/services/moves/types"
import { DAI, FEED, VAULT_HOLDING, type FakeL1 } from "./fixtures"

export const USDC = "0xA0b86991c6218b36c1d19d4a2e9Eb0cE3606eB48" as Address
/** Maker's mainnet LitePSM, which the sdk's swap reads its tokens from. */
const PSM = getAddress("0xf6e72Db5454dd049d0788e411b06CfAF16853042")

/** An asset on `VAULT_HOLDING`'s bridge, bought from and sold to the DAI bridge. */
export const SPOT_HOLDING: SpotRailHolding = {
  id: "eth",
  kind: "spot",
  l2Token: VAULT_HOLDING.l2Token,
  held: { ...VAULT_HOLDING.held, key: "weth" },
  price: { kind: "defillama", coin: `ethereum:${VAULT_HOLDING.held.underlying}` },
  trade: {
    base: VAULT_HOLDING.base,
    executor: {
      ...VAULT_HOLDING.executor,
      adapters: {
        ...VAULT_HOLDING.executor.adapters,
        makerPsm: "0x0000000000000000000000000000000000000ad4",
        uniswapV3: "0x0000000000000000000000000000000000000ad5",
      },
    },
    conversion: "UniswapV3",
    path: [{ fee: 500, token: USDC }],
    maxSlippageBps: 100,
  },
  rail: "executor",
  base: VAULT_HOLDING.base,
}

/**
 * `l1`'s client with a LitePSM of USDC, and a simulated swap step that pays what it takes: the
 * fake's own client answers neither.
 */
function tradingClient(l1: FakeL1): FakeL1["client"] {
  const { client } = l1
  const readContract = (async (request: { address: Address; functionName: string }) =>
    request.address === PSM
      ? { dai: DAI, gem: USDC, to18ConversionFactor: 1n }[request.functionName]
      : client.readContract(request as never)) as PublicClient["readContract"]
  const simulateBlocks = (async (request: {
    blocks: { calls: unknown[]; stateOverrides: [{ stateDiff: [{ value: string }] }] }[]
  }) => {
    const [block] = request.blocks
    if (block?.calls.length !== 3) return client.simulateBlocks(request as never)
    const amount = BigInt(block.stateOverrides[0].stateDiff[0].value)
    return [
      {
        calls: [
          { status: "success", result: 0n },
          { status: "success" },
          { status: "success", result: amount },
        ],
      },
    ]
  }) as unknown as PublicClient["simulateBlocks"]
  return { ...client, readContract, simulateBlocks }
}

/** The spot port over `l1`, its deposits committed as the fake account opens them. */
export const spotRoutesOver = (l1: FakeL1): MoveRoutes<SpotRailHolding, SpotRoute> => ({
  ...spotRoutes({ l1: tradingClient(l1), eth: { feed: FEED } }),
  commitment: async (secret, recipient) => l1.commitment(secret, recipient),
})
