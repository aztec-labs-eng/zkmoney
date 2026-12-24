// The cases every `MoveRoutes` implementation passes.
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeWithdrawalMemo } from "@obsidion/sdk"
import { isAddressEqual, type Address, type Hash, type Hex } from "viem"
import { expect, it } from "vitest"
import type {
  MoveDeposit,
  MoveDirection,
  MoveQuote,
} from "../../../src/engine/moves/moveTransition"
import type {
  MoveArgs,
  MoveBurn,
  MoveRoute,
  MoveRoutes,
  RecoveryKeys,
  RouteHolding,
} from "../../../src/core/services/moves/types"

export interface L1Tx {
  txHash: Hash
  blockNumber: bigint
}

/** What a case makes happen on L1, each in a new block. */
export interface MoveL1 {
  /** Mines an empty block. */
  mine: () => Promise<{ number: bigint; timeMs: number }>
  /** A portal deposit of `amount` committed to `recipientCommitment`, with its block's time. */
  deposit: (
    portal: Address,
    recipientCommitment: Hex,
    amount: bigint,
  ) => Promise<L1Tx & { deposit: MoveDeposit }>
  /** `portal` spends `withdrawalId`, as a release does. */
  release: (portal: Address, withdrawalId: Hex) => Promise<L1Tx>
  /** What `shares` of the held token redeem for now; `assetsOf` rounds down from it. */
  sharePrice: () => Promise<{ shares: bigint; assets: bigint }>
}

export interface MoveRoutesSubject<
  L1 extends MoveL1,
  H extends RouteHolding,
  R extends MoveRoute,
  Q extends MoveQuote,
> {
  /** A fresh L1 for one case. */
  l1: () => L1 | Promise<L1>
  routes: (l1: L1) => MoveRoutes<H, R, Q>
  holding: H
  /** Enough of the burned token for a move either way. */
  amount: bigint
  /** A token `token` reads, and what it reads. */
  token: { address: Address; symbol: string; decimals: number }
  keys: RecoveryKeys
}

export const NONCE = `0x${"3e".repeat(32)}` as Hex
export const OTHER_NONCE = `0x${"4f".repeat(32)}` as Hex
const OTHER_PORTAL = `0x${"fc".repeat(20)}` as Address
const WITHDRAWAL = `0x${"5a".repeat(32)}` as Hex
const OTHER_WITHDRAWAL = `0x${"6b".repeat(32)}` as Hex
const DAY_MS = 24 * 60 * 60_000
const DIRECTIONS = ["in", "out"] as const

/** `in` deposits into the held bridge's portal from the base's; `out` the other way. */
export const sides = <Side>(pair: { base: Side; held: Side }, direction: MoveDirection) =>
  direction === "in"
    ? { source: pair.base, destination: pair.held }
    : { source: pair.held, destination: pair.base }

export function moveRoutesContract<
  L1 extends MoveL1,
  H extends RouteHolding,
  R extends MoveRoute,
  Q extends MoveQuote,
>(subject: MoveRoutesSubject<L1, H, R, Q>): void {
  const { holding, amount, keys } = subject
  const open = async () => {
    const l1 = await subject.l1()
    const routes = subject.routes(l1)
    return { l1, routes, route: await routes.read(holding) }
  }
  const build = async (routes: MoveRoutes<H, R, Q>, route: R, direction: MoveDirection) => {
    const from = AztecAddress.fromBigIntUnsafe(1n)
    const args: MoveArgs = {
      direction,
      amount,
      from,
      nonce: NONCE,
      recipientCommitment: await routes.commitment(new Fr(1n), from),
      recovery: { salt: keys.salt, account: keys.account },
    }
    return { built: routes.build(route, args, await routes.quote(route, direction, amount)), args }
  }

  it("reads the portal and L1 token of the holding's two bridges", async () => {
    const { route } = await open()
    expect(isAddressEqual(route.base.portal, holding.base.portal as Address)).toBe(true)
    expect(isAddressEqual(route.base.token, holding.base.underlying as Address)).toBe(true)
    expect(isAddressEqual(route.held.portal, holding.held.portal as Address)).toBe(true)
    expect(isAddressEqual(route.held.token, holding.held.underlying as Address)).toBe(true)
  })

  it("quotes either way less than the burn, with floors at or below its figures", async () => {
    const { routes, route } = await open()
    for (const direction of DIRECTIONS) {
      const quote = await routes.quote(route, direction, amount)
      expect(quote.routed).toBeGreaterThan(0n)
      expect(quote.minOut).toBeLessThanOrEqual(quote.expectedOut)
      expect(quote.conversionMinOut).toBeLessThanOrEqual(quote.conversionOut)
      // The burn's tx requests its release, so its payload tips no one.
      expect(quote.withdrawalFee).toBe(0n)
      expect(quote.relayerTip).toBe(0n)
      expect(quote.routed).toBeLessThan(amount)
    }
  })

  it("builds either way a burn its executor pays out, which carries its args", async () => {
    const { routes, route } = await open()
    for (const direction of DIRECTIONS) {
      const { built, args } = await build(routes, route, direction)
      const { operation } = built.withdrawal.multiStep
      expect(operation.executor.toString().toLowerCase()).toBe(built.target.toLowerCase())
      expect(operation.amount).toBe(args.amount)
      const memo = operation.recoveryMemo ?? Buffer.alloc(0)
      expect(decodeWithdrawalMemo(memo).vaultMove?.nonce).toBe(args.nonce)
    }
  })

  it("commits a deposit to a 32-byte field, one per secret and recipient", async () => {
    const { routes } = await open()
    const recipient = AztecAddress.fromBigIntUnsafe(1n)
    const commitment = await routes.commitment(new Fr(1n), recipient)
    expect(commitment).toMatch(/^0x[0-9a-f]{64}$/)
    expect(await routes.commitment(new Fr(1n), recipient)).toBe(commitment)
    expect(await routes.commitment(new Fr(2n), recipient)).not.toBe(commitment)
    const other = AztecAddress.fromBigIntUnsafe(2n)
    expect(await routes.commitment(new Fr(1n), other)).not.toBe(commitment)
  })

  it("reads a withdrawal as spent only once its source portal spends that one", async () => {
    const { l1, routes, route } = await open()
    expect(await routes.withdrawalSpent(route, "in", WITHDRAWAL)).toBe(false)
    await l1.release(sides(route, "in").source.portal, WITHDRAWAL)
    expect(await routes.withdrawalSpent(route, "in", WITHDRAWAL)).toBe(true)
    expect(await routes.withdrawalSpent(route, "out", WITHDRAWAL)).toBe(false)
    expect(await routes.withdrawalSpent(route, "in", OTHER_WITHDRAWAL)).toBe(false)
  })

  it("finds a withdrawal's release on its source portal, only in its block: its log, at its time", async () => {
    const { l1, routes, route } = await open()
    const prior = await l1.mine()
    const made = await l1.release(sides(route, "in").source.portal, WITHDRAWAL)
    const after = await l1.mine()
    const at = { from: made.blockNumber, to: made.blockNumber }
    const found = await routes.release(route, "in", WITHDRAWAL, at)
    expect(found).toMatchObject({ txHash: made.txHash, blockNumber: made.blockNumber, logIndex: 0 })
    expect(found?.at).toBeGreaterThanOrEqual(prior.timeMs)
    expect(found?.at).toBeLessThanOrEqual(after.timeMs)
    const later = { from: made.blockNumber + 1n, to: after.number }
    expect(await routes.release(route, "in", WITHDRAWAL, later)).toBeUndefined()
    expect(await routes.release(route, "out", WITHDRAWAL, at)).toBeUndefined()
    expect(await routes.release(route, "in", OTHER_WITHDRAWAL, at)).toBeUndefined()
  })

  it("owns the burns that end in either of its portals, and none that ends in another", async () => {
    const { routes, route } = await open()
    const recipient = AztecAddress.fromBigIntUnsafe(1n)
    const recipientCommitment = await routes.commitment(new Fr(1n), recipient)
    const burnTo = (destination: Address): MoveBurn => ({
      txHash: `0x${"01".repeat(32)}`,
      timestampMs: 0,
      withdrawalId: WITHDRAWAL,
      amount,
      nonce: NONCE,
      recipientCommitment,
      destination,
    })
    for (const direction of DIRECTIONS) {
      const destination = sides(route, direction).destination.portal
      expect(routes.owns(route, burnTo(destination))).toBe(true)
    }
    expect(routes.owns(route, burnTo(OTHER_PORTAL))).toBe(false)
  })

  it("rejects an outcome read whose signal has aborted", async () => {
    const { l1, routes, route } = await open()
    const { args } = await build(routes, route, "in")
    const tx = await l1.release(sides(route, "in").source.portal, WITHDRAWAL)
    const move = { ...args, withdrawalId: WITHDRAWAL, release: { ...tx, logIndex: 0 } }
    const range = { from: 0n, to: await routes.head() }
    const signal = AbortSignal.abort()
    await expect(routes.outcome(route, move, range, signal)).rejects.toMatchObject({
      name: "AbortError",
    })
  })

  it("redeems shares at the vault's price, rounded down", async () => {
    const { l1, routes, route } = await open()
    const price = await l1.sharePrice()
    for (const shares of [0n, 1n, amount, amount + 1n, price.shares, 3n * price.shares]) {
      expect(await routes.assetsOf(route, shares)).toBe((shares * price.assets) / price.shares)
    }
  })

  it("reads a token's symbol and decimals", async () => {
    const { routes } = await open()
    const { address, symbol, decimals } = subject.token
    expect(await routes.token(address)).toEqual({ symbol, decimals })
  })

  it("finds the first block at or after a time, or the head before L1 reaches it", async () => {
    const { l1, routes } = await open()
    const first = await l1.mine()
    const second = await l1.mine()
    expect(await routes.head()).toBe(second.number)
    expect(await routes.blockAt(first.timeMs)).toBe(first.number)
    expect(await routes.blockAt(first.timeMs + 1)).toBe(second.number)
    expect(await routes.blockAt(second.timeMs + DAY_MS)).toBe(second.number)
  })
}
