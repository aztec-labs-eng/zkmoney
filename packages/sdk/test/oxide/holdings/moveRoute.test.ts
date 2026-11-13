import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { UniswapV3AdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import { decodeFunctionData, getAddress } from "viem"
import type { Address, Hex } from "viem"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import {
  assertRouteOnExecutor,
  readHoldingRoute,
} from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  MOVE_RECOVERY_CHUNKS,
  assertMoveFits,
  buildMove,
  compileMove,
} from "../../../src/oxide/holdings/moveRoute.js"
import type { MoveArgs } from "../../../src/oxide/holdings/moveRoute.js"
import {
  DAI,
  ERC4626_ADAPTER,
  EXECUTOR,
  MULTI_STEP,
  PORTAL_DEPOSIT_ADAPTER,
  SANDBOX_SPOT,
  SKY_CONVERTER_ADAPTER,
  UNISWAP_V3_ADAPTER,
  USDS,
  VAULT,
  fakeChain,
  spotHolding,
  vaultHolding,
} from "./holdingFixtures.js"

const COMMITMENT = `0x${"01".repeat(32)}` as Hex
const route = () => readHoldingRoute(fakeChain(), HOLDING_ADAPTERS, vaultHolding("DaiUsds"))

const move = (over: Partial<MoveArgs> = {}): MoveArgs => ({
  direction: "in",
  minOut: 7n,
  conversionMinOut: 9n,
  recipientCommitment: COMMITMENT,
  from: AztecAddress.fromNumberUnsafe(2),
  amount: 1_000n,
  proverTip: 1n,
  relayerTip: 2n,
  recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` as Address },
  recoveryMemo: Buffer.from([1, 2, 3]),
  ...over,
})

const calls = (direction: "in" | "out") =>
  route().then((r) => compileMove(r, move({ direction })).calls)

describe("compileMove", () => {
  it("converts, then deposits into the vault, then into the vault's portal, moving in", async () => {
    expect(await calls("in")).toEqual([
      { target: SKY_CONVERTER_ADAPTER, call: "daiToUsds" },
      { target: ERC4626_ADAPTER, call: "erc4626Deposit" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it("redeems, then converts back, then deposits into the base's portal, moving out", async () => {
    expect(await calls("out")).toEqual([
      { target: ERC4626_ADAPTER, call: "erc4626Redeem" },
      { target: SKY_CONVERTER_ADAPTER, call: "usdsToDai" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it.each(["in", "out"] as const)(
    "only deposits into the other portal for a holding of the base's token, moving %s",
    async (direction) => {
      const spot = await readHoldingRoute(
        fakeChain(),
        HOLDING_ADAPTERS,
        spotHolding("None", DAI, SANDBOX_SPOT),
      )
      expect(buildMove(spot, move({ direction })).calls).toEqual([
        { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
      ])
    },
  )
})

describe("a spot holding of USDS over DaiUsds", () => {
  it.each([
    { direction: "in" as const, call: "daiToUsds" },
    { direction: "out" as const, call: "usdsToDai" },
  ])(
    "converts at Sky's converter and swaps nothing, moving $direction",
    async ({ direction, call }) => {
      const spot = await readHoldingRoute(
        fakeChain(),
        HOLDING_ADAPTERS,
        spotHolding("DaiUsds", USDS, SANDBOX_SPOT),
      )
      expect(buildMove(spot, move({ direction })).calls).toEqual([
        { target: SKY_CONVERTER_ADAPTER, call },
        { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
      ])
    },
  )
})

describe("buildMove", () => {
  it("burns to the executor a route that runs on its adapters, carrying the memo", async () => {
    const built = buildMove(await route(), move())
    expect(built.operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(built.operation.recoveryMemo).toEqual(Buffer.from([1, 2, 3]))
    expect(built.payload.relayerTip).toBe(2n)
    expect(() =>
      assertRouteOnExecutor({ executor: EXECUTOR, payload: built.payload }, MULTI_STEP),
    ).not.toThrow()
    expect(built.recoveryChunks).toBeLessThanOrEqual(MOVE_RECOVERY_CHUNKS)
  })

  it("refuses a move whose recovery data outgrows a sponsored withdrawal", async () => {
    const holding = await route()
    const memo = Buffer.alloc(2_000)
    expect(() => buildMove(holding, move({ recoveryMemo: memo }))).toThrow(
      expect.objectContaining({ code: "move.routeTooLong" }),
    )
    expect(() => assertMoveFits(holding, "out", memo)).toThrow(
      expect.objectContaining({ code: "move.routeTooLong" }),
    )
    expect(() => assertMoveFits(holding, "out", Buffer.alloc(0))).not.toThrow()
  })
})

describe("a move with a tip lane", () => {
  const OPERATION_EXECUTOR = `0x${"0e".repeat(20)}` as Address
  const SLICE = 30n
  const { uniswapV3, erc4626 } = adapters({
    chainId: 1n,
    configs: { uniswapV3: { address: UNISWAP_V3_ADAPTER }, erc4626: { address: ERC4626_ADAPTER } },
  })
  const toDai = uniswapV3.exactIn({
    path: { tokenIn: VAULT, hops: [{ fee: 500, tokenOut: DAI }] },
    minOut: 5n,
  })
  const tipLane = (steps = [toDai]) => ({ amount: SLICE, steps, to: OPERATION_EXECUTOR })
  const withTip = (over: Partial<MoveArgs> = {}) =>
    move({ direction: "out", relayerTip: 0n, tipLane: tipLane(), ...over })

  it("pays its slice at its first adapter, and its steps run first, paying the OperationExecutor", async () => {
    const { route: compiled, calls } = compileMove(await route(), withTip())
    expect(compiled.transfers).toEqual([{ amount: SLICE, recipient: UNISWAP_V3_ADAPTER }])
    expect(calls.map((step) => step.call)).toEqual([
      "uniswapV3ExactIn",
      "erc4626Redeem",
      "usdsToDai",
      "portalDeposit",
    ])
    const { args } = decodeFunctionData({ abi: UniswapV3AdapterAbi, data: compiled.steps[0]!.data })
    expect(args.at(-1)).toBe(getAddress(OPERATION_EXECUTOR))
  })

  it("takes the slice as a fixed transfer, beside a zero relayer tip", async () => {
    const built = buildMove(await route(), withTip())
    expect(built.payload.relayerTip).toBe(0n)
    expect(built.payload.transfers).toEqual([{ amount: SLICE, recipient: UNISWAP_V3_ADAPTER }])
  })

  it("refuses a tip lane paid at the adapter the move's first step runs on", async () => {
    const r = await route()
    const redeem = erc4626.redeem({ vault: { asset: USDS, share: VAULT }, minOut: 1n })
    expect(() => compileMove(r, withTip({ tipLane: tipLane([redeem]) }))).toThrow(/both paid at/)
  })

  it("passes the executor's guard, which never sees the OperationExecutor in a step's calldata", async () => {
    const { payload } = buildMove(await route(), withTip())
    expect(() => assertRouteOnExecutor({ executor: EXECUTOR, payload }, MULTI_STEP)).not.toThrow()
  })
})
