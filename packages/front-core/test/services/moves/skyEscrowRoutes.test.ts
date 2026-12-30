// @vitest-environment node
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { MULTICALL3_ADDRESS } from "@obsidion/sdk"
import type { ScannedWithdrawEvent } from "@obsidion/sdk"
import { SkyEscrowFactoryAbi, SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import { EscrowBaseAbi } from "@obsidion/l1-contracts/artifacts.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { decodeFunctionData, getAddress, isAddressEqual, multicall3Abi } from "viem"
import type { Address, Hex } from "viem"
import { describe, expect, it } from "vitest"
import type { MoveDirection } from "../../../src/engine/moves/moveTransition"
import type { BuiltBurn, MoveArgs } from "../../../src/core/services/moves/types"
import { skyEscrow, skyRoute } from "../../../src/core/services/bridge/skyEscrowLeg"
import {
  l1ExecutorReads,
  skyEscrowExecutors,
  skyEscrowMoveBurns,
  skyEscrowRoutes,
} from "../../../src/core/services/moves/skyEscrowRoutes"
import type { SkyEscrowRoute } from "../../../src/core/services/moves/skyEscrowRoutes"
import { SWAP_ESCROW_RECOVERY_DEADLINE_S } from "../../../src/oxide/swapEscrowRecovery"
import {
  DAI,
  DAI_PORTAL,
  fakeL1,
  MAIN_EXECUTOR,
  RECOVERY_KEYS,
  RETIRED_SKY_EXECUTOR,
  SKY_EXECUTOR,
  SKY_FACTORY,
  SKY_HOLDING,
  SUSDS_PORTAL,
} from "./fixtures"
import type { FakeL1 } from "./fixtures"
import { moveRoutesContract, NONCE } from "./moveRoutesContract"

const WAD = 10n ** 18n
const AMOUNT = 100n * WAD
/** The tip an older build's escrow pays its run. */
const ESCROW_TIP = 3n * 10n ** 16n
const OTHER = `0x${"0f".repeat(20)}` as Address
/** DAI a release leaves at an escrow. */
const FUNDED = 97n * WAD

const NONCE_BYTES = new Uint8Array(32).fill(7)
const routesOver = (l1: FakeL1) => skyEscrowRoutes({ l1: l1.client, nonce: () => NONCE_BYTES })

/** The escrow burn an older build built for `args`, at the address its args derive. */
const olderBurn = (_l1: FakeL1, route: SkyEscrowRoute, args: MoveArgs): BuiltBurn<"skyEscrow"> => {
  const { salt, account } = args.recovery
  const address = skyEscrow.predict(route.factory, {
    route: skyRoute(args.direction),
    recipientCommitment: args.recipientCommitment,
    recoveryCommitment: deriveRecoveryCommitment(
      salt,
      EthAddress.fromString(account),
    ).toString() as Hex,
    relayerTip: ESCROW_TIP,
    nonce: args.nonce,
  })
  return {
    rail: "skyEscrow",
    escrow: { factory: route.factory, address, tip: ESCROW_TIP },
    target: address,
    withdrawal: {},
    releaseTip: 0n,
  }
}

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

/** Sky's recovery takes its escrow's DAI and releases no withdrawal. */
const noRelease = () => Promise.reject(new Error("a Sky recovery releases nothing"))

/** An unstake an older build built on `route`, and the move a store keeps of it. */
const unstake = async (routes: ReturnType<typeof routesOver>, route: SkyEscrowRoute) => {
  const args = await argsFor(routes, "out")
  const built = olderBurn(fakeL1(), route, args)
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
    withdrawalId: `0x${"5a".repeat(32)}` as Hex,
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
    keys: RECOVERY_KEYS,
    olderBurn,
    recoveredToken: (route) => route.base.token,
  })
})

describe("skyEscrowRoutes", () => {
  const PORTALS = { dai: DAI_PORTAL, sUsds: SUSDS_PORTAL }
  it.each([
    { what: "DAI", holding: SKY_HOLDING, portals: { ...PORTALS, dai: OTHER } },
    { what: "sUSDS", holding: SKY_HOLDING, portals: { ...PORTALS, sUsds: OTHER } },
  ])(
    "refuses a factory's $what portal other than the holding's bridges'",
    async ({ holding, portals }) => {
      const l1 = fakeL1()
      l1.factoryPortals = portals
      await expect(routesOver(l1).read(holding)).rejects.toMatchObject({
        code: "move.routeMismatch",
      })
    },
  )

  it("reports an L1 failure while it reads a route under a code, the fault as its cause", async () => {
    const l1 = fakeL1()
    const fault = new Error("execution reverted")
    const failing = skyEscrowRoutes({
      l1: { ...l1.client, readContract: () => Promise.reject(fault) },
      nonce: () => NONCE_BYTES,
    })
    await expect(failing.read(SKY_HOLDING)).rejects.toMatchObject({
      code: "move.routeUnread",
      cause: fault,
    })
  })

  it("reads only a recovery of DAI as the move's, after one of stray sUSDS", async () => {
    const { l1, routes, route } = await open()
    const { built, move } = await unstake(routes, route)
    const release = { ...(await l1.fund(built.escrow.address, FUNDED)), logIndex: 0 }
    const released = { ...move, release }
    const stray = l1.recoveryCall({
      escrow: built.escrow.address,
      to: OTHER,
      token: SKY_HOLDING.held.underlying as Address,
    })
    const first = await l1.send(stray)
    const strayOnly = { from: first.blockNumber, to: first.blockNumber }
    expect(await routes.outcome(route, released, strayOnly)).toBeUndefined()
    await l1.fund(built.escrow.address, FUNDED)
    const sent = await l1.send(await routes.recover!(route, move, RECOVERY_KEYS, OTHER, noRelease))
    const both = { from: first.blockNumber, to: sent.blockNumber }
    expect(await routes.outcome(route, released, both)).toMatchObject({
      kind: "recovered",
      txHash: sent.txHash,
      token: getAddress(DAI),
    })
  })

  it("recovers an unrun escrow's DAI after deploying it, in one Multicall3 call", async () => {
    const { l1, routes, route } = await open()
    const { built, move } = await unstake(routes, route)
    const release = { ...(await l1.fund(built.escrow.address, FUNDED)), logIndex: 0 }
    const head = await l1.client.getBlock()
    const call = await routes.recover!(route, move, RECOVERY_KEYS, OTHER, noRelease)
    expect(call.to).toBe(MULTICALL3_ADDRESS)
    const { args } = decodeFunctionData({ abi: multicall3Abi, data: call.data })
    const [deploy, recover] = args[0] as readonly { target: Address; callData: Hex }[]
    expect(deploy?.target).toBe(SKY_FACTORY)
    const deployed = decodeFunctionData({ abi: SkyEscrowFactoryAbi, data: deploy!.callData })
    expect(deployed.functionName).toBe("deploy")
    expect(isAddressEqual(recover!.target, built.escrow.address)).toBe(true)
    const recovered = decodeFunctionData({ abi: EscrowBaseAbi, data: recover!.callData })
    const [, account, , to, token, nonce, deadline] = recovered.args as readonly unknown[]
    expect({ account, to, token, nonce, deadline }).toEqual({
      account: getAddress(RECOVERY_KEYS.account),
      to: getAddress(OTHER),
      token: route.base.token,
      nonce: `0x${"07".repeat(32)}`,
      deadline: head.timestamp + SWAP_ESCROW_RECOVERY_DEADLINE_S,
    })
    const sent = await l1.send(call)
    const at = { from: sent.blockNumber, to: sent.blockNumber }
    expect(await routes.outcome(route, { ...move, release }, at)).toMatchObject({
      kind: "recovered",
      txHash: sent.txHash,
      to: getAddress(OTHER),
    })
  })

  it("recovers DAI that reached an escrow its run deployed directly, and none the keys do not open", async () => {
    const { l1, routes, route } = await open()
    const { built, move } = await unstake(routes, route)
    await l1.run(move)
    await l1.fund(built.escrow.address, FUNDED)
    const call = await routes.recover!(route, move, RECOVERY_KEYS, OTHER, noRelease)
    expect(isAddressEqual(call.to, built.escrow.address)).toBe(true)
    const others = { ...RECOVERY_KEYS, salt: new Fr(99n) }
    await expect(routes.recover!(route, move, others, OTHER, noRelease)).rejects.toMatchObject({
      code: "move.recoveryKeysMismatch",
    })
  })

  it("refuses to recover an escrow that holds no DAI, before the account signs", async () => {
    const { l1, routes, route } = await open()
    const { built, move } = await unstake(routes, route)
    const signed: Hex[] = []
    const keys = {
      ...RECOVERY_KEYS,
      sign: async (digest: Hex) => {
        signed.push(digest)
        return RECOVERY_KEYS.sign(digest)
      },
    }
    const empty = { code: "move.escrowEmpty" }
    await expect(routes.recover!(route, move, keys, OTHER, noRelease)).rejects.toMatchObject(empty)
    await l1.fund(built.escrow.address, FUNDED)
    await l1.run(move)
    await expect(routes.recover!(route, move, keys, OTHER, noRelease)).rejects.toMatchObject(empty)
    expect(signed).toEqual([])
  })
})

describe("skyEscrowExecutors", () => {
  it("reads the holding's Sky executor as fee-free, and Main's with its fee", async () => {
    const l1 = fakeL1()
    const read = skyEscrowExecutors(l1ExecutorReads(l1.client), [SKY_HOLDING])
    expect(await read(SKY_EXECUTOR)).toEqual({
      address: getAddress(SKY_EXECUTOR),
      kind: "sky",
      portal: getAddress(SUSDS_PORTAL),
      fee: 0n,
    })
    expect(await read(MAIN_EXECUTOR)).toMatchObject({ kind: "plain", fee: l1.withdrawalFee })
  })

  it("reads a Sky executor the holding no longer names as fee-free too", async () => {
    const read = skyEscrowExecutors(l1ExecutorReads(fakeL1().client), [SKY_HOLDING])
    expect(await read(RETIRED_SKY_EXECUTOR)).toMatchObject({ kind: "sky", fee: 0n })
  })

  it("fails to read an address that is no executor", async () => {
    const read = skyEscrowExecutors(l1ExecutorReads(fakeL1().client), [SKY_HOLDING])
    await expect(read(OTHER)).rejects.toThrow()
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
    finalizationRequest: "0x",
    executor: SKY_EXECUTOR,
    withdrawalFee: 0n,
    l1Recipient: ESCROW,
    amount: 500n,
    proverTip: 0n,
    relayerTip: 3n,
    ...(memo ? { sky: memo } : {}),
  })
  const source = (burns: ScannedWithdrawEvent[], timestampMs?: number) => ({
    scanWithdrawals: async () => ({ withdrawals: burns, unread: [] }),
    blockTimestampMs: async () => timestampMs,
  })
  const range = { factories: [SKY_FACTORY], fromBlock: 0, toBlockExclusive: 10 }

  // A swap's or a bridge-out's burn pays an escrow too, here one of a factory at the same address.
  const { route: _, recipientCommitment: __, ...escrow } = sky(SKY_FACTORY)
  const swap: ScannedWithdrawEvent["swap"] = {
    ...escrow,
    output: "USDC",
    recipient: OTHER,
    daiForGas: 0n,
    minEthForGas: 0n,
  }
  const bridge: ScannedWithdrawEvent["bridge"] = {
    ...escrow,
    provider: "across",
    chainId: 8453,
    token: "USDT",
    recipient: OTHER,
    fee: 1n,
    minReceived: 2n,
  }

  it("reads the factories' escrow burns as moves, carrying each burn's withdrawal", async () => {
    const burns: ScannedWithdrawEvent[] = [
      burn(1, sky(SKY_FACTORY)),
      burn(2),
      burn(3, sky(OTHER)),
      { ...burn(4), swap },
      { ...burn(5), bridge },
    ]
    const { burns: read } = await skyEscrowMoveBurns(source(burns, 12_000), range)
    expect(read).toEqual([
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
