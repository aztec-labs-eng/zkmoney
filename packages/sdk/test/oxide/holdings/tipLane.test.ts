import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { UniswapV3AdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import { adapters, withdrawalRoute } from "@oxide/l1-contracts/multi_step/index.js"
import { decodeFunctionData } from "viem"
import type { Hex, PublicClient } from "viem"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import type { HoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { quoteMove } from "../../../src/oxide/holdings/moveQuote.js"
import { assertMoveFits, buildMove, compileMove } from "../../../src/oxide/holdings/moveRoute.js"
import type { MoveArgs } from "../../../src/oxide/holdings/moveRoute.js"
import { TIP_LANE_MIN_OUT, sizeTipLane } from "../../../src/oxide/holdings/tipLane.js"
import type { TipLane } from "../../../src/oxide/holdings/tipLane.js"
import { assertVaultSwapFits } from "../../../src/oxide/holdings/vaultSwapRoute.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  EXECUTOR,
  MULTI_STEP,
  OPERATION_EXECUTOR,
  PORTAL_DEPOSIT_ADAPTER,
  UNISWAP_V3_ADAPTER,
  USDS,
  WETH,
  WETH_ADAPTER,
} from "./holdingFixtures.js"
import {
  ETH_FEED,
  NOW,
  ONE,
  WBTC,
  fakeChain,
  pair,
  usdcVault,
  wbtcSpot,
  wethSpot,
} from "./mainnetChain.js"

const MEMO = encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"02".repeat(32)}` } })
const LANE: TipLane = { amount: 30n, minOut: 7n }

const move = (over: Partial<MoveArgs> = {}): MoveArgs => ({
  direction: "out",
  minOut: 1n,
  conversionMinOut: 1n,
  recipientCommitment: `0x${"01".repeat(32)}`,
  from: AztecAddress.fromNumberUnsafe(2),
  amount: ONE,
  proverTip: 0n,
  relayerTip: 5n,
  recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` },
  recoveryMemo: MEMO,
  ...over,
})

const routes = async () => {
  const [weth, wbtc] = await Promise.all([
    pair(wethSpot(), usdcVault()),
    pair(wbtcSpot(), usdcVault()),
  ])
  return { weth: weth.from, wbtc: wbtc.from, vault: weth.to }
}

const withDeployment = (route: HoldingRoute, over: Partial<HoldingRoute["deployment"]>) => ({
  ...route,
  deployment: { ...route.deployment, ...over },
})

const refused = (code: string) => expect.objectContaining({ code })

describe("a sell's tip lane", () => {
  it("is one fixed transfer whose swap pays the OperationExecutor, then the sell on the rest", async () => {
    const { weth } = await routes()
    const { route, calls } = compileMove(weth, move({ tipLane: LANE }))
    expect(route.transfers).toEqual([{ amount: LANE.amount, recipient: UNISWAP_V3_ADAPTER }])
    const { args } = decodeFunctionData({ abi: UniswapV3AdapterAbi, data: route.steps[0]!.data })
    expect([args[2], args.at(-1)]).toEqual([LANE.minOut, OPERATION_EXECUTOR])
    expect(calls.at(-1)).toEqual({ target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" })
    const { payload } = buildMove(weth, move({ tipLane: LANE }))
    expect(() => assertRouteOnExecutor({ executor: EXECUTOR, payload }, MULTI_STEP)).not.toThrow()
  })

  it("prefixes the sell with an unwrap and a wrap only for the token the WETH adapter wraps", async () => {
    const { weth } = await routes()
    const callsOf = (route: HoldingRoute, over: Partial<MoveArgs>) =>
      compileMove(route, move(over)).calls.map(({ call }) => call)
    expect(callsOf(weth, { tipLane: LANE })).toEqual([
      "uniswapV3ExactIn",
      "unwrapWeth",
      "wrapEth",
      "uniswapV3ExactIn",
      "portalDeposit",
    ])
    expect(callsOf(weth, { direction: "in" })).not.toContain("unwrapWeth")
    const wrapsOther = withDeployment(weth, { wethAdapter: { address: WETH_ADAPTER, token: WBTC } })
    expect(() => compileMove(wrapsOther, move({ tipLane: LANE }))).toThrow(
      refused("move.noTipRoute"),
    )
  })

  it("refuses a sell of an asset the WETH adapter does not wrap, as WBTC", async () => {
    const { wbtc } = await routes()
    expect(() => buildMove(wbtc, move({ tipLane: LANE }))).toThrow(refused("move.noTipRoute"))
    expect(() => assertMoveFits(wbtc, "out", MEMO)).toThrow(refused("move.noTipRoute"))
  })

  it("pays the relayer in the lane's DAI, with no relayer tip", async () => {
    const { weth } = await routes()
    const built = buildMove(weth, move({ tipLane: LANE }))
    expect([built.payoutToken, built.payload.relayerTip]).toEqual([DAI, 0n])
  })

  it.each([
    {
      case: "pays another token than the base's",
      over: { base: { portal: EXECUTOR, token: USDS } },
    },
    { case: "has no OperationExecutor to pay", over: { operationExecutor: undefined } },
  ])("refuses a lane that $case", async ({ over }) => {
    const { weth } = await routes()
    const route = withDeployment(weth, over)
    expect(() => compileMove(route, move({ tipLane: LANE }))).toThrow(refused("move.noTipRoute"))
  })

  it("is the quote's alone: a sell needs one and nothing else takes one", async () => {
    const { weth, vault } = await routes()
    expect(() => compileMove(weth, move())).toThrow(refused("invariant"))
    expect(() => compileMove(vault, move({ tipLane: LANE }))).toThrow(refused("invariant"))
  })

  it("fits a WETH sell in the recovery budget, but not a swap of WETH into a vault", async () => {
    const { weth, vault } = await routes()
    expect(buildMove(weth, move({ tipLane: LANE })).recoveryChunks).toBe(7)
    expect(() => assertMoveFits(weth, "out", MEMO)).not.toThrow()
    expect(() => assertVaultSwapFits(weth, vault, MEMO)).toThrow(refused("move.routeTooLong"))
  })

  it("leaves a vault exit's payload as it was", async () => {
    const { vault } = await routes()
    const built = buildMove(vault, move())
    expect(built.recoveryChunks).toBe(5)
    const digest = createHash("sha256").update(built.operation.userPayload).digest("hex")
    expect(digest).toBe(STEAK_USDC_EXIT)
  })
})

describe("Oxide's route builder at the pin", () => {
  // The WETH prefix exists because of this refusal; when a repin lifts it, drop the prefix.
  it("still refuses two lanes paid at one adapter", () => {
    const { uniswapV3, portalDeposit } = adapters({
      chainId: 1n,
      configs: {
        uniswapV3: { address: UNISWAP_V3_ADAPTER },
        portalDeposit: { address: PORTAL_DEPOSIT_ADAPTER },
      },
    })
    const sell = uniswapV3.exactIn({
      path: { tokenIn: WETH, hops: [{ fee: 500, tokenOut: DAI }] },
      minOut: 1n,
    })
    const deposit = portalDeposit.deposit({
      portal: { address: EXECUTOR, asset: DAI },
      recipientCommitment: `0x${"01".repeat(32)}`,
    })
    expect(() =>
      withdrawalRoute({ token: WETH })
        .fixed(1n, (lane) => lane.step(sell).to(OPERATION_EXECUTOR))
        .remainder((lane) => lane.step(sell).end(deposit)),
    ).toThrow(/both paid at/)
  })
})

/** The mainnet fake, whose lane pool pays `pays` of each slice; `asked` is every slice quoted. */
function pool(pays: (slice: bigint) => bigint, client: PublicClient = fakeChain()) {
  const asked: bigint[] = []
  const simulateBlocks = async ({ blocks: [block] }: never) => {
    const { stateOverrides } = block as { stateOverrides: [{ stateDiff: [{ value: Hex }] }] }
    const slice = BigInt(stateOverrides[0].stateDiff[0].value)
    asked.push(slice)
    const paid = { status: "success", result: pays(slice) }
    return [{ calls: [{ status: "success", result: 0n }, { status: "success" }, paid] }]
  }
  return { asked, client: { ...client, simulateBlocks } as unknown as PublicClient }
}

describe("sizeTipLane", () => {
  /** What the lane must swap for at 0.01 DAI, with WETH's 2% slippage. */
  const TARGET = (TIP_LANE_MIN_OUT * 10_200n) / 10_000n

  it("raises a small tip to 0.01 DAI, and keeps a larger one", async () => {
    const { weth } = await routes()
    const { client } = pool(() => 10n ** 18n)
    expect((await sizeTipLane(client, weth, 1n)).minOut).toBe(TIP_LANE_MIN_OUT)
    expect((await sizeTipLane(client, weth, 5n * TIP_LANE_MIN_OUT)).minOut).toBe(
      5n * TIP_LANE_MIN_OUT,
    )
  })

  it("raises the slice once when the pool pays a wei under the target", async () => {
    const { weth } = await routes()
    const quoted = pool(() => (quoted.asked.length === 1 ? TARGET - 1n : TARGET))
    const lane = await sizeTipLane(quoted.client, weth, 1n)
    const [first, second] = quoted.asked as [bigint, bigint]
    const scaled = first * TARGET * 10_002n
    expect(second).toBe((scaled + (TARGET - 1n) * 10_000n - 1n) / ((TARGET - 1n) * 10_000n) + 1n)
    expect(lane).toEqual({ amount: second, minOut: TIP_LANE_MIN_OUT })
  })

  it("clears a pool that rounds its output down to a stablecoin's last unit", async () => {
    const { weth } = await routes()
    // A USDC unit in DAI wei, and a tip that is not a whole number of them.
    const unit = 10n ** 12n
    const tip = 77_368_065_415_765_000n
    const { client } = pool((slice) => ((slice * 3_000n * 9_975n) / 10_000n / unit) * unit)
    await expect(sizeTipLane(client, weth, tip)).resolves.toMatchObject({ minOut: tip })
  })

  it("refuses a pool that still pays under the target", async () => {
    const { weth } = await routes()
    const { client, asked } = pool(() => TARGET - 1n)
    await expect(sizeTipLane(client, weth, 1n)).rejects.toMatchObject({ code: "move.poolOffPrice" })
    expect(asked).toHaveLength(2)
  })

  it("refuses a stale price", async () => {
    const { weth } = await routes()
    const chain = fakeChain()
    const readContract = (read: { functionName: string }) =>
      read.functionName === "latestRoundData"
        ? [1n, 3_000n * 10n ** 8n, 0n, NOW - 2n * 3_600n, 1n]
        : chain.readContract(read as never)
    const { client } = pool(() => TARGET, { ...chain, readContract } as unknown as PublicClient)
    await expect(sizeTipLane(client, weth, 1n)).rejects.toMatchObject({ code: "move.priceUnread" })
  })
})

describe("quoteMove of a WETH sell", () => {
  it("tips through a lane of at least 0.01 DAI and routes the rest", async () => {
    const client = fakeChain()
    const { weth } = await routes()
    const quoted = await quoteMove(client, weth, {
      direction: "out",
      amount: ONE,
      eth: { feed: ETH_FEED },
      recoveryMemo: MEMO,
    })
    expect(quoted.relayerTip).toBe(0n)
    expect(quoted.tipLane!.minOut).toBeGreaterThanOrEqual(TIP_LANE_MIN_OUT)
    expect(quoted.routed).toBe(ONE - quoted.tipLane!.amount)
  })
})

/** The sha256 of a steakUSDC exit's payload, as built before tip lanes. */
const STEAK_USDC_EXIT = "7e4a871c4ea6c6047d5eafd7c93da6d1f54b28d3ba3815edc2c8e47dd598d65c"
