// @vitest-environment node
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ScannedWithdrawEvent } from "@obsidion/sdk"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { L1_OPERATION_BROADCAST_TIERS } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { decodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal_executor.js"
import { getAddress, isAddressEqual, maxUint256 } from "viem"
import type { Address, Hex } from "viem"
import { describe, expect, it } from "vitest"
import type { MoveDirection } from "../../../src/engine/moveTransition"
import {
  skyEscrowExecutors,
  skyEscrowMoveBurns,
  skyEscrowRoutes,
} from "../../../src/core/services/moves/skyEscrowRoutes"
import type { SkyEscrowRoute } from "../../../src/core/services/moves/skyEscrowRoutes"
import {
  DAI,
  DAI_PORTAL,
  fakeL1,
  L2_BROADCASTER,
  MAIN_EXECUTOR,
  MAIN_SUBSIDY,
  RECOVERY_KEYS,
  SKY_EXECUTOR,
  SKY_FACTORY,
  SKY_HOLDING,
  SKY_SUBSIDY,
  SUSDS_PORTAL,
} from "./fixtures"
import type { FakeL1 } from "./fixtures"
import { moveRoutesContract, NONCE } from "./moveRoutesContract"

const WAD = 10n ** 18n
const AMOUNT = 100n * WAD
/** More than any release costs, so the release tip it prices is zero. */
const COVERING = 10n ** 30n
const OTHER = `0x${"0f".repeat(20)}` as Address

/** The wallet's Broadcaster binding: the builder only names its broadcast methods. */
const broadcaster = async (address: string) =>
  ({
    address: AztecAddress.fromStringUnsafe(address),
    methods: Object.fromEntries(
      L1_OPERATION_BROADCAST_TIERS.map(({ method }) => [method, () => ({})]),
    ),
  } as never)

const routesOver = (l1: FakeL1) => skyEscrowRoutes({ l1: l1.client, broadcaster })

const open = async (l1 = fakeL1()) => {
  const routes = routesOver(l1)
  return { l1, routes, route: await routes.read(SKY_HOLDING) }
}

const argsFor = async (routes: ReturnType<typeof routesOver>, direction: MoveDirection) => ({
  direction,
  amount: AMOUNT,
  from: AztecAddress.fromBigIntUnsafe(1n),
  nonce: NONCE,
  recipientCommitment: await routes.commitment(new Fr(1n), AztecAddress.fromBigIntUnsafe(1n)),
  recovery: { salt: RECOVERY_KEYS.salt, account: RECOVERY_KEYS.account },
})

/** An unstake built on `route`, and the move a store keeps of it. */
const unstake = async (routes: ReturnType<typeof routesOver>, route: SkyEscrowRoute) => {
  const args = await argsFor(routes, "out")
  const built = routes.build(route, args, await routes.quote(route, "out", AMOUNT))
  const move = {
    ...built,
    id: "move-1",
    holdingId: SKY_HOLDING.id,
    direction: "out" as const,
    amount: AMOUNT,
    nonce: NONCE,
    recipientCommitment: args.recipientCommitment,
    scanFrom: 0n,
    phase: "burned" as const,
    startTime: 0,
  }
  return { built, move }
}

describe("skyEscrowRoutes keeps the MoveRoutes contract", () => {
  moveRoutesContract({
    l1: () => fakeL1(),
    routes: routesOver,
    holding: SKY_HOLDING,
    amount: AMOUNT,
    token: { address: DAI, symbol: "DAI", decimals: 18 },
    limits: { maxDeposit: maxUint256, maxRedeem: maxUint256 },
    keys: RECOVERY_KEYS,
    escrowTip: (quote) => quote.escrowTip,
  })
})

describe("skyEscrowRoutes", () => {
  it.each([
    { what: "factory", holding: SKY_HOLDING, portals: { dai: OTHER, sUsds: SUSDS_PORTAL } },
    {
      what: "Sky executor",
      holding: {
        ...SKY_HOLDING,
        escrow: { ...SKY_HOLDING.escrow, withdrawalExecutor: MAIN_EXECUTOR },
      },
      portals: { dai: DAI_PORTAL, sUsds: SUSDS_PORTAL },
    },
  ])(
    "refuses a $what that serves other portals than the holding's bridges",
    async ({ holding, portals }) => {
      const l1 = fakeL1()
      l1.factoryPortals = portals
      const routes = routesOver(l1)
      await expect(routes.read(holding)).rejects.toMatchObject({ code: "move.routeMismatch" })
    },
  )

  it("prices each direction's release with the subsidy of the executor its burn pays", async () => {
    const { l1, routes, route } = await open()
    l1.subsidies.set(SKY_SUBSIDY.toLowerCase(), COVERING)
    expect((await routes.quote(route, "out", AMOUNT)).releaseTip).toBe(0n)
    expect((await routes.quote(route, "in", AMOUNT)).releaseTip).toBeGreaterThan(0n)
    l1.subsidies.set(SKY_SUBSIDY.toLowerCase(), 0n)
    l1.subsidies.set(MAIN_SUBSIDY.toLowerCase(), COVERING)
    expect((await routes.quote(route, "in", AMOUNT)).releaseTip).toBe(0n)
    expect((await routes.quote(route, "out", AMOUNT)).releaseTip).toBeGreaterThan(0n)
  })

  it("quotes a stake as DAI routed into shares, less Main's fee and both tips", async () => {
    const { l1, routes, route } = await open()
    l1.price = { shares: WAD, assets: 2n * WAD }
    const quote = await routes.quote(route, "in", AMOUNT)
    const routed = AMOUNT - l1.withdrawalFee - quote.releaseTip - quote.escrowTip
    expect(quote).toEqual({
      releaseTip: quote.releaseTip,
      escrowTip: quote.escrowTip,
      routed,
      relayerTip: quote.releaseTip + quote.escrowTip,
      conversionOut: routed,
      conversionMinOut: 0n,
      expectedOut: routed / 2n,
      minOut: 0n,
    })
    expect(quote.escrowTip).toBeGreaterThan(0n)
  })

  it("quotes an unstake as the DAI it redeems for, with both tips in shares", async () => {
    const { l1, routes, route } = await open()
    l1.price = { shares: WAD, assets: 2n * WAD }
    const quote = await routes.quote(route, "out", AMOUNT)
    const net = 2n * AMOUNT - quote.releaseTip - quote.escrowTip
    expect(quote).toEqual({
      releaseTip: quote.releaseTip,
      escrowTip: quote.escrowTip,
      routed: net / 2n,
      relayerTip: AMOUNT - net / 2n,
      conversionOut: net,
      conversionMinOut: 0n,
      expectedOut: 2n * AMOUNT,
      minOut: 0n,
    })
  })

  it("refuses an amount the release's costs or the escrow's tip leave nothing of", async () => {
    const { l1, routes, route } = await open()
    await expect(routes.quote(route, "in", l1.withdrawalFee)).rejects.toMatchObject({
      code: "move.tipsExceedAmount",
    })
    l1.subsidies.set(MAIN_SUBSIDY.toLowerCase(), COVERING)
    const short = routes.quote(route, "in", l1.withdrawalFee + 1n)
    const error = await short.catch((e: unknown) => e)
    expect(error).toMatchObject({ code: "move.tipsExceedAmount" })
    const tips = BigInt((error as { data: { tips: string } }).data.tips)
    expect(tips).toBeGreaterThan(l1.withdrawalFee + 1n)
  })

  it.each([
    { direction: "in" as const, route: SkyRoute.Stake, executor: MAIN_EXECUTOR, fee: 10n ** 16n },
    { direction: "out" as const, route: SkyRoute.Unstake, executor: SKY_EXECUTOR, fee: 0n },
  ])(
    "builds a move $direction's burn through $executor, broadcast by Main, on the quoted tips",
    async ({ direction, route: skyRoute, executor, fee }) => {
      const { routes, route } = await open()
      const quote = await routes.quote(route, direction, AMOUNT)
      const built = routes.build(route, await argsFor(routes, direction), quote)
      const options = built.withdrawal.escrow
      expect(options).toMatchObject({
        executor: getAddress(executor),
        withdrawalFee: fee,
        broadcaster: AztecAddress.fromStringUnsafe(L2_BROADCASTER).toString(),
        memo: { sky: { route: skyRoute, relayerTip: quote.escrowTip, factory: SKY_FACTORY } },
      })
      const payload = decodePlainWithdrawalPayload(options!.userPayload)
      expect(payload.relayerTip).toBe(quote.releaseTip)
      expect(built.escrow.tip).toBe(quote.escrowTip)
    },
  )

  it("reads only a recovery of DAI as the move's, after one of stray sUSDS", async () => {
    const { l1, routes, route } = await open()
    const { built, move } = await unstake(routes, route)
    const stray = l1.recoveryCall({
      escrow: built.escrow.address,
      to: OTHER,
      token: SKY_HOLDING.held.underlying as Address,
    })
    const first = await l1.send(stray)
    const strayOnly = { from: first.blockNumber, to: first.blockNumber }
    expect(await routes.outcome(route, built, strayOnly)).toBeUndefined()
    const sent = await l1.send(await routes.recover!(route, move, RECOVERY_KEYS, OTHER))
    const both = { from: first.blockNumber, to: sent.blockNumber }
    expect(await routes.outcome(route, built, both)).toMatchObject({
      kind: "recovered",
      txHash: sent.txHash,
      token: getAddress(DAI),
    })
  })

  it("recovers an escrow its run deployed directly, and none the keys do not open", async () => {
    const { l1, routes, route } = await open()
    const { built, move } = await unstake(routes, route)
    await l1.run(built)
    const call = await routes.recover!(route, move, RECOVERY_KEYS, OTHER)
    expect(isAddressEqual(call.to, built.escrow.address)).toBe(true)
    const others = { ...RECOVERY_KEYS, salt: new Fr(99n) }
    await expect(routes.recover!(route, move, others, OTHER)).rejects.toMatchObject({
      code: "move.recoveryKeysMismatch",
    })
  })
})

describe("skyEscrowExecutors", () => {
  it("reads the holding's Sky executor as fee-free, and Main's with its fee", async () => {
    const l1 = fakeL1()
    const read = skyEscrowExecutors(l1.client, SKY_HOLDING)
    expect(await read(SKY_EXECUTOR)).toEqual({
      address: getAddress(SKY_EXECUTOR),
      kind: "sky",
      portal: getAddress(SUSDS_PORTAL),
      fee: 0n,
    })
    expect(await read(MAIN_EXECUTOR)).toMatchObject({ kind: "plain", fee: l1.withdrawalFee })
  })
})

describe("skyEscrowMoveBurns", () => {
  const ESCROW = getAddress(`0x${"e5".repeat(20)}`)
  const sky = (factory: Address) => ({
    factory,
    route: SkyRoute.Unstake,
    recipientCommitment: `0x${"0c".repeat(32)}` as Hex,
    recoveryCommitment: `0x${"0d".repeat(32)}` as Hex,
    relayerTip: 7n,
    nonce: NONCE,
  })
  // The source keeps a memo only when its args derive `l1Recipient`, so the escrow is stubbed.
  const burn = (n: number, memo?: ReturnType<typeof sky>): ScannedWithdrawEvent => ({
    txHash: `0x${n.toString(16).padStart(64, "0")}`,
    blockNumber: n,
    withdrawalId: `0x${n.toString(16).padStart(64, "1")}`,
    executor: SKY_EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: ESCROW,
    amount: 500n,
    proverTip: 0n,
    relayerTip: 3n,
    ...(memo ? { sky: memo } : {}),
  })
  const source = (burns: ScannedWithdrawEvent[], timestampMs?: number) => ({
    listWithdrawals: async () => burns,
    blockTimestampMs: async () => timestampMs,
  })
  const range = { factory: SKY_FACTORY, fromBlock: 0, toBlockExclusive: 10 }

  it("reads the factory's escrow burns as moves, carrying each burn's withdrawal", async () => {
    const burns = [burn(1, sky(SKY_FACTORY)), burn(2), burn(3, sky(OTHER))]
    expect(await skyEscrowMoveBurns(source(burns, 12_000), range)).toEqual([
      {
        rail: "skyEscrow",
        escrow: { factory: SKY_FACTORY, address: ESCROW, tip: 7n },
        txHash: burns[0]!.txHash,
        timestampMs: 12_000,
        withdrawalId: burns[0]!.withdrawalId,
        amount: 500n,
        nonce: NONCE,
        recipientCommitment: `0x${"0c".repeat(32)}`,
      },
    ])
  })

  it("fails a scan whose burn's block it cannot time, rather than drop the burn", async () => {
    await expect(
      skyEscrowMoveBurns(source([burn(1, sky(SKY_FACTORY))]), range),
    ).rejects.toMatchObject({ code: "scan.incomplete" })
  })
})
