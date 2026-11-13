import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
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
  USDS,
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

  it("only deposits into the other portal for a holding of the base's token, moving in", async () => {
    const spot = await readHoldingRoute(
      fakeChain(),
      HOLDING_ADAPTERS,
      spotHolding("None", DAI, SANDBOX_SPOT),
    )
    expect(buildMove(spot, move()).calls).toEqual([
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })
})

describe("a spot holding of USDS over DaiUsds", () => {
  const spot = () =>
    readHoldingRoute(fakeChain(), HOLDING_ADAPTERS, spotHolding("DaiUsds", USDS, SANDBOX_SPOT))

  it("converts at Sky's converter and swaps nothing, moving in", async () => {
    expect(buildMove(await spot(), move()).calls).toEqual([
      { target: SKY_CONVERTER_ADAPTER, call: "daiToUsds" },
      { target: PORTAL_DEPOSIT_ADAPTER, call: "portalDeposit" },
    ])
  })

  it("refuses a move out, whose lane and route would both start at Sky's converter", async () => {
    const tipLane = { amount: 1n, minOut: 1n }
    const route = await spot()
    expect(() => buildMove(route, move({ direction: "out", tipLane }))).toThrow(
      expect.objectContaining({ code: "move.noTipRoute" }),
    )
  })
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
