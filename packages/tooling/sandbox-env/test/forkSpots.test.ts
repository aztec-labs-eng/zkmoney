import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import { ContractFunctionZeroDataError, zeroAddress, type Address, type Hex } from "viem"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { freezeForkSpots } from "../scripts/lib/forkSpots.js"
import type { ForkSpot } from "../scripts/lib/sandboxHoldings.js"

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const FEED: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"
const STUB: Hex = "0x5157"
const weth: ForkSpot = {
  tag: "weth",
  name: "Wrapped Ether",
  kind: "spot",
  conversion: "UniswapV3",
  token: { address: WETH },
  price: { feed: FEED },
  path: [{ fee: 500, token: WETH }],
}

/** An L1 whose feed answers `feed` (or throws it) and whose factory has every pool but `noPool`. */
function l1({
  feed = { decimals: 8, answer: 196125175597n } as { decimals: number; answer: bigint } | Error,
  code = "0x6080" as Hex,
  noPool = false,
} = {}) {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    if (functionName === "getPool") return noPool ? zeroAddress : WETH
    if (feed instanceof Error) throw feed
    return functionName === "decimals" ? feed.decimals : [1n, feed.answer, 0n, 0n, 1n]
  })
  return { getCode: async () => code, readContract } as unknown as ExtendedViemWalletClient
}

const deployed: { answer: bigint; decimals: number }[] = []
const deployFeed = async (answer: bigint, decimals: number): Promise<Address> => {
  deployed.push({ answer, decimals })
  return `0x${String(deployed.length).padStart(40, "0")}`
}
const freeze = (client: ExtendedViemWalletClient, fork = true, bridged: Address[] = []) =>
  freezeForkSpots({ client, fork, usdc: USDC, stubCode: STUB, bridged, spots: [weth], deployFeed })

describe("freezing a fork row's feed", () => {
  beforeEach(() => {
    deployed.length = 0
  })

  it("deploys a mock at the feed's answer and decimals", async () => {
    const frozen = await freeze(l1())
    expect(deployed).toEqual([{ decimals: 8, answer: 196125175597n }])
    expect([...frozen.keys()]).toEqual(["weth"])
  })

  it.each([
    ["off a fork", () => freeze(l1(), false)],
    ["on a token another bridge holds", () => freeze(l1(), true, [WETH])],
    ["on the $1 stub", () => freeze(l1({ code: STUB }))],
    ["without a pool of its path", () => freeze(l1({ noPool: true }))],
    [
      "on a feed that answers nothing",
      () => freeze(l1({ feed: new ContractFunctionZeroDataError({ functionName: "decimals" }) })),
    ],
    ["on a feed that is no USD feed", () => freeze(l1({ feed: { decimals: 18, answer: 1n } }))],
  ])("freezes nothing %s", async (_, run) => {
    expect((await run()).size).toBe(0)
    expect(deployed).toEqual([])
  })

  it("fails on a read the RPC could not serve, rather than leave the row out", async () => {
    await expect(freeze(l1({ feed: new Error("upstream RPC timed out") }))).rejects.toThrow(
      /timed out/,
    )
    expect(deployed).toEqual([])
  })
})
