// The cases every `MoveRoutes` implementation passes.
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeWithdrawalMemo } from "@obsidion/sdk"
import { isAddressEqual, type Address, type Hash, type Hex } from "viem"
import { expect, it } from "vitest"
import type {
  L1Log,
  MoveDeposit,
  MoveDirection,
  MoveQuote,
  MoveRecord,
} from "../../../src/engine/moves/moveTransition"
import type {
  BuiltBurn,
  L1Call,
  MoveArgs,
  MoveBurn,
  MoveRoute,
  MoveRoutes,
  RailMove,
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
  /**
   * Anyone runs the burn's escrow, which deposits into its route's destination portal under the
   * burn's commitment in the same tx; `assets`: what the vault took in or paid out.
   */
  run: (burn: BuiltBurn<"skyEscrow">) => Promise<L1Tx & { assets: bigint; deposit: MoveDeposit }>
  /** A release pays `escrow` `amount` of the token a recovery returns, and nothing runs it. */
  fund: (escrow: Address, amount: bigint) => Promise<L1Tx>
  /** Any account sends `call`; a run names the escrow it empties. */
  send: (call: L1Call, escrow?: Address) => Promise<L1Tx>
  /** What `shares` of the held token redeem for now; `assetsOf` rounds down from it. */
  sharePrice: () => Promise<{ shares: bigint; assets: bigint }>
  /** What the base bridge's plain withdrawal executor takes from each burn. */
  withdrawalFee: bigint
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
  /** The escrow tip `quote` prices; undefined for a rail without an escrow. */
  escrowTip: (quote: Q) => bigint | undefined
  /** The token an unrun escrow's recovery returns for a move in `direction`. */
  recoveredToken: (route: R, direction: MoveDirection) => Address
}

export const NONCE = `0x${"3e".repeat(32)}` as Hex
export const OTHER_NONCE = `0x${"4f".repeat(32)}` as Hex
const OTHER_FACTORY = `0x${"fb".repeat(20)}` as Address
const OTHER_PORTAL = `0x${"fc".repeat(20)}` as Address
const RECIPIENT = `0x${"0d".repeat(20)}` as Address
const WITHDRAWAL = `0x${"5a".repeat(32)}` as Hex
const OTHER_WITHDRAWAL = `0x${"6b".repeat(32)}` as Hex
const DAY_MS = 24 * 60 * 60_000
const DIRECTIONS = ["in", "out"] as const

/** `in` deposits into the held bridge's portal from the base's; `out` the other way. */
export const sides = <Side>(pair: { base: Side; held: Side }, direction: MoveDirection) =>
  direction === "in"
    ? { source: pair.base, destination: pair.held }
    : { source: pair.held, destination: pair.base }

function escrowBurn(built: BuiltBurn): BuiltBurn<"skyEscrow"> {
  if (built.rail !== "skyEscrow") throw new Error(`a ${built.rail} burn pays no escrow`)
  return built
}

/** A tx that paid an escrow, as the move's release: its log at `logIndex`, by default its first. */
const releasedIn = ({ txHash, blockNumber }: L1Tx, logIndex = 0): L1Log => ({
  txHash,
  blockNumber,
  logIndex,
})

/** What a run's outcome reads of the deposit it made. */
const ranDeposit = (ran: L1Tx & { deposit: MoveDeposit }) => ({
  deposit: ran.deposit,
  txHash: ran.txHash,
  blockNumber: ran.blockNumber,
})

/** The move record a build saves, from what the burn was built with, and its burn's withdrawal. */
function moveOf<Rail extends BuiltBurn["rail"]>(
  built: BuiltBurn<Rail>,
  args: MoveArgs,
  holding: RouteHolding,
): RailMove<Rail> & { withdrawalId: Hex } {
  const { direction, amount, nonce, recipientCommitment } = args
  return {
    ...built,
    withdrawalId: WITHDRAWAL,
    id: `move-${nonce}`,
    holdingId: holding.id,
    direction,
    amount,
    nonce,
    recipientCommitment,
    scanFrom: 0n,
    phase: "burned",
    startTime: 0,
  }
}

export function moveRoutesContract<
  L1 extends MoveL1,
  H extends RouteHolding,
  R extends MoveRoute,
  Q extends MoveQuote,
>(subject: MoveRoutesSubject<L1, H, R, Q>): void {
  const { holding, amount, keys } = subject
  const isEscrowRail = holding.rail === "skyEscrow"
  const open = async () => {
    const l1 = await subject.l1()
    const routes = subject.routes(l1)
    return { l1, routes, route: await routes.read(holding) }
  }
  const build = async (
    routes: MoveRoutes<H, R, Q>,
    route: R,
    direction: MoveDirection,
    nonce = NONCE,
  ) => {
    const quote = await routes.quote(route, direction, amount)
    const from = AztecAddress.fromBigIntUnsafe(1n)
    const args: MoveArgs = {
      direction,
      amount,
      from,
      nonce,
      recipientCommitment: await routes.commitment(new Fr(1n), from),
      recovery: { salt: keys.salt, account: keys.account },
    }
    const built = routes.build(route, args, quote)
    return { built, args, quote, move: moveOf(built, args, holding) }
  }
  const recovery = async (
    routes: MoveRoutes<H, R, Q>,
    route: R,
    { move }: Awaited<ReturnType<typeof build>>,
  ) => {
    if (!routes.recover) throw new Error("the escrow rail recovers")
    return routes.recover(route, move, keys, RECIPIENT, async () => {
      throw new Error("an escrow's recovery releases nothing")
    })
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
      expect(quote.routed + quote.relayerTip).toBeLessThanOrEqual(amount)
      expect(quote.minOut).toBeLessThanOrEqual(quote.expectedOut)
      expect(quote.conversionMinOut).toBeLessThanOrEqual(quote.conversionOut)
    }
  })

  // An escrow rail's move in pays the base's plain executor, which takes a fee; the multi-step
  // executor takes none.
  it("charges a fee only on an escrow rail's move in, and routes what the fee and tips leave", async () => {
    const { l1, routes, route } = await open()
    const quote = {
      in: await routes.quote(route, "in", amount),
      out: await routes.quote(route, "out", amount),
    }
    if (isEscrowRail) expect(l1.withdrawalFee).toBeGreaterThan(0n)
    expect(quote.in.withdrawalFee).toBe(isEscrowRail ? l1.withdrawalFee : 0n)
    expect(quote.out.withdrawalFee).toBe(0n)
    for (const q of [quote.in, quote.out])
      expect(q.relayerTip + q.withdrawalFee + q.routed).toBe(amount)
  })

  it("builds either way a burn of its rail, which carries its args; an escrow burn its tip", async () => {
    const { routes, route } = await open()
    expect(routes.rail).toBe(holding.rail)
    const skyRoutes = new Set<unknown>()
    for (const direction of DIRECTIONS) {
      const { built, args, quote } = await build(routes, route, direction)
      const burn: BuiltBurn = built
      expect(burn.rail).toBe(holding.rail)
      const tip = burn.rail === "skyEscrow" ? burn.escrow.tip : undefined
      expect(tip).toBe(subject.escrowTip(quote))
      if (burn.rail === "executor") {
        const { destination } = sides(route, direction)
        expect(isAddressEqual(burn.destination, destination.portal)).toBe(true)
        const run = burn.withdrawal.multiStep
        expect(run?.operation.executor.toString().toLowerCase()).toBe(burn.target.toLowerCase())
        expect(run?.operation.amount).toBe(args.amount)
        const memo = run?.operation.recoveryMemo ?? Buffer.alloc(0)
        expect(decodeWithdrawalMemo(memo).vaultMove?.nonce).toBe(args.nonce)
        expect(burn.withdrawal.escrow).toBeUndefined()
        continue
      }
      expect(isAddressEqual(burn.target, burn.escrow.address)).toBe(true)
      const paid = burn.withdrawal.escrow
      expect(paid?.escrow.toString().toLowerCase()).toBe(burn.target.toLowerCase())
      const sky = paid && "sky" in paid.memo ? paid.memo.sky : undefined
      expect(sky).toMatchObject({
        recipientCommitment: args.recipientCommitment,
        nonce: args.nonce,
        relayerTip: burn.escrow.tip,
      })
      skyRoutes.add(sky?.route)
    }
    if (isEscrowRail) expect(skyRoutes.size).toBe(2)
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

  it("owns the burns its route builds, and none of another factory, portal or rail", async () => {
    const { routes, route } = await open()
    const { built, args } = await build(routes, route, "in")
    const read = {
      txHash: `0x${"01".repeat(32)}`,
      timestampMs: 0,
      withdrawalId: WITHDRAWAL,
      amount: args.amount,
      nonce: args.nonce,
      recipientCommitment: args.recipientCommitment,
    }
    const burn: MoveBurn = { ...read, ...built }
    expect(routes.owns(route, burn)).toBe(true)
    if (burn.rail === "skyEscrow") {
      const elsewhere = { ...burn.escrow, factory: OTHER_FACTORY }
      expect(routes.owns(route, { ...read, rail: "skyEscrow", escrow: elsewhere })).toBe(false)
      const executorBurn = { ...read, rail: "executor" as const, destination: route.held.portal }
      expect(routes.owns(route, executorBurn)).toBe(false)
    }
    if (burn.rail === "executor") {
      expect(routes.owns(route, { ...burn, destination: OTHER_PORTAL })).toBe(false)
      const escrow = { factory: OTHER_FACTORY, address: OTHER_FACTORY, tip: 0n }
      expect(routes.owns(route, { ...read, rail: "skyEscrow", escrow })).toBe(false)
    }
  })

  it.runIf(isEscrowRail)(
    "reads an escrow's run, the vault's figure and the run's deposit, only over its blocks",
    async () => {
      const { l1, routes, route } = await open()
      const { built, move } = await build(routes, route, "in")
      const other = await build(routes, route, "in", OTHER_NONCE)
      const release = releasedIn(await l1.fund(escrowBurn(built).escrow.address, 97n))
      const released = { ...move, release }
      const head = await routes.head()
      expect(await routes.outcome(route, released, { from: 0n, to: head })).toBeUndefined()
      const otherRan = await l1.run(escrowBurn(other.built))
      const atOther = { from: otherRan.blockNumber, to: otherRan.blockNumber }
      expect(await routes.outcome(route, released, atOther)).toBeUndefined()
      const ran = await l1.run(escrowBurn(built))
      const after = await l1.mine()
      const at = { from: ran.blockNumber, to: ran.blockNumber }
      expect(await routes.outcome(route, released, at)).toEqual({
        kind: "ran",
        assets: ran.assets,
        deposit: ranDeposit(ran),
      })
      const before = { from: 0n, to: ran.blockNumber - 1n }
      expect(await routes.outcome(route, released, before)).toBeUndefined()
      const later = { from: ran.blockNumber + 1n, to: after.number }
      expect(await routes.outcome(route, released, later)).toBeUndefined()
    },
  )

  // Anyone can fund and run a move's escrow, before its release as after it (ZKM-2143).
  it.runIf(isEscrowRail)(
    "reads the escrow's first run from the move's release on, and none before it",
    async () => {
      for (const direction of DIRECTIONS) {
        const { l1, routes, route } = await open()
        const { built, move } = await build(routes, route, direction)
        const burn = escrowBurn(built)
        await l1.run(burn)
        const release = releasedIn(await l1.fund(burn.escrow.address, 97n))
        const released = { ...move, release }
        const all = async () => ({ from: 0n, to: await routes.head() })
        expect(await routes.outcome(route, released, await all())).toBeUndefined()
        const ran = await l1.run(burn)
        await l1.run(burn)
        expect(await routes.outcome(route, released, await all())).toEqual({
          kind: "ran",
          assets: ran.assets,
          deposit: ranDeposit(ran),
        })
      }
    },
  )

  // Anyone can submit the release, in a tx that first runs the escrow on dust of their own.
  it.runIf(isEscrowRail)(
    "reads no run its release's own tx logs before the release, and the first run after it",
    async () => {
      const { l1, routes, route } = await open()
      const { built, move } = await build(routes, route, "in")
      const burn = escrowBurn(built)
      const dust = await l1.run(burn)
      await l1.fund(burn.escrow.address, 97n)
      const released = { ...move, release: releasedIn(dust, 2) }
      const all = async () => ({ from: 0n, to: await routes.head() })
      expect(await routes.outcome(route, released, await all())).toBeUndefined()
      const ran = await l1.run(burn)
      expect(await routes.outcome(route, released, await all())).toEqual({
        kind: "ran",
        assets: ran.assets,
        deposit: ranDeposit(ran),
      })
    },
  )

  // Anyone can deposit to the move's commitment on its destination portal (ZKM-1969).
  it.runIf(isEscrowRail)(
    "reads the deposit the move's run made, not one another tx made to the move's commitment",
    async () => {
      const { l1, routes, route } = await open()
      const { built, move } = await build(routes, route, "in")
      const burn = escrowBurn(built)
      const release = releasedIn(await l1.fund(burn.escrow.address, 97n))
      const { destination } = sides(route, "in")
      await l1.deposit(destination.portal, move.recipientCommitment, 5n)
      const ran = await l1.run(burn)
      await l1.deposit(destination.portal, move.recipientCommitment, 6n)
      const range = { from: 0n, to: await routes.head() }
      expect(await routes.outcome(route, { ...move, release }, range)).toMatchObject({
        kind: "ran",
        deposit: ranDeposit(ran),
      })
    },
  )

  it.runIf(isEscrowRail)(
    "recovers an unrun escrow's token to an address either way, which its outcome reads, and none of an empty escrow",
    async () => {
      for (const direction of DIRECTIONS) {
        const { l1, routes, route } = await open()
        const mine = await build(routes, route, direction)
        const other = await build(routes, route, direction, OTHER_NONCE)
        const empty = { code: "move.escrowEmpty" }
        await expect(recovery(routes, route, mine)).rejects.toMatchObject(empty)
        const release = releasedIn(await l1.fund(escrowBurn(mine.built).escrow.address, 97n))
        const released = { ...mine.move, release }
        await l1.fund(escrowBurn(other.built).escrow.address, 97n)
        const otherSent = await l1.send(await recovery(routes, route, other))
        const atOther = { from: otherSent.blockNumber, to: otherSent.blockNumber }
        expect(await routes.outcome(route, released, atOther)).toBeUndefined()
        const sent = await l1.send(await recovery(routes, route, mine))
        const at = { from: sent.blockNumber, to: sent.blockNumber }
        const outcome = await routes.outcome(route, released, at)
        if (outcome?.kind !== "recovered") throw new Error(`the outcome is ${outcome?.kind}`)
        expect(outcome).toMatchObject({ txHash: sent.txHash, blockNumber: sent.blockNumber })
        expect(isAddressEqual(outcome.to, RECIPIENT)).toBe(true)
        const token = subject.recoveredToken(route, direction)
        expect(isAddressEqual(outcome.token, token)).toBe(true)
        const before = { from: 0n, to: sent.blockNumber - 1n }
        expect(await routes.outcome(route, released, before)).toBeUndefined()
      }
    },
  )

  // The first takes all the release paid: whatever reaches the escrow later is someone else's.
  it.runIf(isEscrowRail)(
    "reads whichever of a run and a recovery of the same escrow comes first in one range",
    async () => {
      const { l1, routes, route } = await open()
      const made = await build(routes, route, "in")
      const burn = escrowBurn(made.built)
      const release = releasedIn(await l1.fund(burn.escrow.address, 97n))
      const released = { ...made.move, release }
      const call = await recovery(routes, route, made)
      const ran = await l1.run(burn)
      const sent = await l1.send(call)
      const range = { from: release.blockNumber, to: sent.blockNumber }
      expect(await routes.outcome(route, released, range)).toEqual({
        kind: "ran",
        assets: ran.assets,
        deposit: ranDeposit(ran),
      })

      const again = await open()
      const first = await build(again.routes, again.route, "in")
      const paid = escrowBurn(first.built)
      const releasedFirst = {
        ...first.move,
        release: releasedIn(await again.l1.fund(paid.escrow.address, 97n)),
      }
      const recovered = await again.l1.send(await recovery(again.routes, again.route, first))
      const later = await again.l1.run(paid)
      const both = { from: recovered.blockNumber, to: later.blockNumber }
      expect(await again.routes.outcome(again.route, releasedFirst, both)).toMatchObject({
        kind: "recovered",
        txHash: recovered.txHash,
      })
    },
  )

  it("rejects an outcome read whose signal has aborted", async () => {
    const { l1, routes, route } = await open()
    const { move } = await build(routes, route, "in")
    const release = releasedIn(await l1.release(sides(route, "in").source.portal, WITHDRAWAL))
    const range = { from: 0n, to: await routes.head() }
    const signal = AbortSignal.abort()
    await expect(routes.outcome(route, { ...move, release }, range, signal)).rejects.toMatchObject({
      name: "AbortError",
    })
  })

  it.runIf(isEscrowRail)(
    "runs a funded escrow either way, which its outcome reads, and refuses one with nothing to run",
    async () => {
      for (const direction of DIRECTIONS) {
        const { l1, routes, route } = await open()
        const { move } = await build(routes, route, direction)
        const record: MoveRecord = move
        if (!routes.run || record.rail !== "skyEscrow") throw new Error("the escrow rail runs")
        const run = () => routes.run!(route, move, keys)
        await expect(run()).rejects.toMatchObject({ code: "move.escrowRan" })
        const release = releasedIn(await l1.fund(record.escrow.address, 97n))
        const sent = await l1.send(await run(), record.escrow.address)
        const at = { from: sent.blockNumber, to: sent.blockNumber }
        expect(await routes.outcome(route, { ...move, release }, at)).toMatchObject({
          kind: "ran",
          assets: 97n,
          deposit: { txHash: sent.txHash, blockNumber: sent.blockNumber, deposit: { amount: 97n } },
        })
        await expect(run()).rejects.toMatchObject({ code: "move.escrowRan" })
      }
    },
  )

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
