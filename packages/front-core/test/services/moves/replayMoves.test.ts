// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { getAddress, type Address } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WITHDRAWAL_SUBMIT_TIMEOUT_MS } from "../../../src/engine/withdrawals/withdrawals"
import { holdingEarned, holdingLedger } from "../../../src/engine/balances/holdingLedger"
import { RELAYER_MAX_PENDING_AGE_MS } from "../../../src/engine/moves/moveState"
import type { MoveItem } from "../../../src/engine/feed/activityFeed"
import type { MoveDirection, MoveRecord } from "../../../src/engine/moves/moveTransition"
import { MOVE_SCAN_SPAN } from "../../../src/engine/moves/moveScanCursor"
import type { MoveBurn } from "../../../src/core/services/moves/types"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord } from "../../../src/engine/store/persistentStore"
import { feedOf } from "../../engine/feedFixtures"
import {
  DAI,
  DAI_PORTAL,
  fakeAccount,
  fakeL1,
  SKY_HOLDING,
  SUSDS,
  VAULT_B_HOLDING,
  VAULT_HOLDING,
  VAULT_PORTAL,
} from "./fixtures"
import { NONCE, sides } from "./moveRoutesContract"
import {
  endAsOlderBuild,
  heldMove,
  L1_START,
  MOVE_AMOUNT,
  moveWorld,
  runVaultRoute,
  type WorldOptions,
  type MoveWorld,
} from "./moveWorld"

const VAULT = VAULT_HOLDING.id
const TO = getAddress(`0x${"0d".repeat(20)}`)
const RAN = { assets: 97n, deposit: 90n }

/** What the Savings feed shows of each move, whichever device built it. */
async function savingsFeed(world: MoveWorld) {
  const moves = (await world.moves.view.get()).records
  const withdrawals = (await world.withdrawals.list.get()).records
  const shown = (item: MoveItem) => ({
    nonce: item.move.nonce,
    direction: item.move.direction,
    amount: item.move.amount,
    phase: item.move.phase,
    state: item.state.kind,
    deposit: item.move.deposit?.amount,
    assets: item.move.assets,
    recoveredTo: item.move.recoveredTo,
  })
  const items = feedOf({ moves: [...moves], withdrawals: [...withdrawals] }).savings.items
  return items.map(shown).sort((a, b) => a.nonce.localeCompare(b.nonce))
}

/** A device that made moves, and a fresh one on the same account and L1. */
async function devices() {
  const first = await moveWorld()
  const fresh = await moveWorld({ l1: first.l1, account: first.account })
  return { first, fresh }
}

describe("replayPass", () => {
  it("rebuilds a move whose release has not run as burned, from its burn", async () => {
    const { first, fresh } = await devices()
    const made = await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    const burn = await first.withdrawals.get(made.withdrawalLocalId ?? "")

    expect((await fresh.replay()).written).toBe(1)
    const [move] = (await fresh.moves.view.get()).records
    expect(move).toMatchObject({
      phase: "burned",
      holdingId: VAULT,
      direction: "in",
      amount: MOVE_AMOUNT,
      nonce: made.nonce,
      withdrawalId: burn?.withdrawalId,
      replayedFrom: burn?.l2TxHash,
      startTime: fresh.clock.now,
    })
    expect((await fresh.replay()).written).toBe(0)
  })

  it("reads a burn the node had not indexed on a later pass, and keeps a move it omits", async () => {
    const { first, fresh } = await devices()
    const made = await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    const hash = (await first.withdrawals.get(made.withdrawalLocalId ?? ""))?.l2TxHash ?? ""
    first.l1.unread.add(hash)
    expect(await fresh.replay()).toEqual({ written: 0, unread: true, skipped: 0 })

    first.l1.unread.delete(hash)
    expect(await fresh.replay()).toEqual({ written: 1, unread: false, skipped: 0 })
    const [move] = (await fresh.moves.view.get()).records
    first.l1.unread.add(hash)
    expect((await fresh.replay()).written).toBe(0)
    expect((await fresh.moves.view.get()).records).toEqual([move])
  })

  it("never saves a second record of a move this device saved during the pass's reads", async () => {
    let during: (() => Promise<unknown>) | undefined
    const world = await moveWorld({
      routes: (routes) => ({
        ...routes,
        read: async (holding) => {
          const run = during
          during = undefined
          await run?.()
          return routes.read(holding)
        },
      }),
    })
    during = () => world.service.add(VAULT, MOVE_AMOUNT, "op-1")

    expect((await world.replay()).written).toBe(0)
    expect((await world.moves.view.get()).records).toHaveLength(1)
  })

  it("rebuilds a run move with its deposit and the vault's figure, which keeps it earning", async () => {
    const { first, fresh } = await devices()
    const made = await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    const ran = await runVaultRoute(first, made, RAN)

    await fresh.replay()
    const [move] = (await fresh.moves.view.get()).records
    expect(move).toMatchObject({
      phase: "depositSeen",
      assets: RAN.assets,
      releasedAt: ran.deposit.at,
      l1: { releaseTx: ran.txHash, depositTx: ran.txHash },
    })
    await fresh.settle()
    const claimed = await fresh.read(move?.id ?? "")
    expect(claimed.phase).toBe("claimed")
    const ledger = holdingLedger([claimed], new Map())
    expect(ledger).toMatchObject({ basis: 97n, shares: 90n, excluded: [] })
    expect(holdingEarned(ledger, 99n, 90n, 18)).toBe(2n)
  })

  it("rebuilds a burn from the base as a move in, and one from the held bridge as a move out", async () => {
    const { first, fresh } = await devices()
    const into = await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    await runVaultRoute(first, into, RAN)
    await first.settle()
    const out = await first.service.withdraw(VAULT, MOVE_AMOUNT, "op-2")

    expect((await fresh.replay()).written).toBe(2)
    const directions = (await fresh.moves.view.get()).records.map((m) => [m.nonce, m.direction])
    expect(directions).toEqual(
      expect.arrayContaining([
        [into.nonce, "in"],
        [out.nonce, "out"],
      ]),
    )
  })

  it("skips a burn whose deposit opens to another account's secret", async () => {
    const { first } = await devices()
    await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    const salts = () => ({ recipient: new Fr(9n), recovery: new Fr(8n) })
    const other = await moveWorld({ l1: first.l1, account: { ...first.account, salts } })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await other.replay()).toMatchObject({ written: 0, skipped: 1 })
    expect((await other.moves.view.get()).records).toEqual([])
  })

  it("skips, and counts, a burn no holding's route owns", async () => {
    const { first } = await devices()
    await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    const other = await moveWorld({
      l1: first.l1,
      account: first.account,
      holdings: [VAULT_B_HOLDING],
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await other.replay()).toMatchObject({ written: 0, skipped: 1 })
  })

  it("gives a fresh database the feed the device that moved shows, once every burn is indexed", async () => {
    const { first, fresh } = await devices()
    const into = await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    await runVaultRoute(first, into, RAN)
    await first.settle()
    const out = await first.service.withdraw(VAULT, MOVE_AMOUNT, "op-2")
    await runVaultRoute(first, out, { assets: 44n, deposit: 44n })
    await first.settle()
    const recovered = await first.service.add(VAULT, MOVE_AMOUNT, "op-3")
    first.clock.now += RELAYER_MAX_PENDING_AGE_MS
    await first.service.recover(recovered.id, TO)
    const late = await first.service.add(VAULT, MOVE_AMOUNT, "op-4")
    const lateHash = (await first.withdrawals.get(late.withdrawalLocalId ?? ""))?.l2TxHash ?? ""
    first.l1.unread.add(lateHash)
    const shown = await savingsFeed(first)
    expect(shown.map((m) => [m.direction, m.phase])).toEqual(
      expect.arrayContaining([
        ["in", "claimed"],
        ["out", "claimed"],
        ["in", "recovered"],
        ["in", "burned"],
      ]),
    )
    expect(shown).toHaveLength(4)

    expect(await fresh.replay()).toEqual({ written: 3, unread: true, skipped: 0 })
    await fresh.settle()
    expect(await savingsFeed(fresh)).toEqual(shown.filter((m) => m.nonce !== late.nonce))
    first.l1.unread.delete(lateHash)
    await fresh.replay()
    await fresh.settle()
    expect(await savingsFeed(fresh)).toEqual(shown)
  })
})

/**
 * A move an older build closed on this device while its burn still went out: one whose burn waited
 * past the drop time ended `dropped`, and one a node answered dropped for ended `failed`.
 */
async function closedThenSent(closed: "failed" | "dropped") {
  const { world, move, adding, free } = await heldMove()
  world.clock.now += WITHDRAWAL_SUBMIT_TIMEOUT_MS
  if (closed === "dropped") await endAsOlderBuild(world, move, "dropped")
  free()
  await adding
  if (closed === "failed") await endAsOlderBuild(world, move, "failed")
  expect(await world.read(move.id)).toMatchObject({ phase: closed })
  return { world, move }
}

describe("replayPass: a move this device closed while its burn went out", () => {
  it.each(["failed", "dropped"] as const)(
    "reopens a %s move from its burn on chain under its own id, and claims its deposit once",
    async (closed) => {
      const { world, move } = await closedThenSent(closed)
      await runVaultRoute(world, move, { assets: 97n, deposit: 90n })

      expect(await world.replay()).toEqual({ written: 1, unread: false, skipped: 0 })
      await world.settle()
      const moves = (await world.moves.view.get()).records
      expect(moves).toEqual([
        expect.objectContaining({
          id: move.id,
          startTime: move.startTime,
          quote: move.quote,
          phase: "claimed",
          deposit: expect.objectContaining({ amount: 90n }),
        }),
      ])
      expect(await savingsFeed(world)).toMatchObject([{ phase: "claimed", state: "done" }])
      expect(await world.account.balance(VAULT_HOLDING.held)).toBe(90n)

      expect((await world.replay()).written).toBe(0)
      await world.settle()
      expect(await world.account.balance(VAULT_HOLDING.held)).toBe(90n)
    },
  )

  it("reads such a burn this device saw land on a later pass, while the node does not list it", async () => {
    const { world, move } = await closedThenSent("dropped")
    const hash = (await world.withdrawals.get(move.withdrawalLocalId ?? ""))?.l2TxHash ?? ""
    world.l1.pending.add(hash)

    expect(await world.replay()).toEqual({ written: 0, unread: true, skipped: 0 })
    world.l1.pending.delete(hash)
    expect(await world.replay()).toEqual({ written: 1, unread: false, skipped: 0 })
    expect(await world.read(move.id)).toMatchObject({ id: move.id, phase: "burned" })
  })

  it("waits for no burn that paid an older build's escrow, which may never have run", async () => {
    const { world, move } = await closedThenSent("dropped")
    const localId = move.withdrawalLocalId ?? ""
    const burn = await world.withdrawals.get(localId)
    if (!burn) throw new Error("no burn")
    world.l1.pending.add(burn.l2TxHash ?? "")
    const fields = { phase: burn.phase, toEscrow: true as const }
    await world.withdrawals.apply(localId, { type: "patch", fields })

    expect(await world.replay()).toEqual({ written: 0, unread: false, skipped: 0 })
    expect(await world.read(move.id)).toMatchObject({ phase: "dropped" })
  })
})

const ESCROW = getAddress(`0x${"e5".repeat(20)}`)

/**
 * An account whose first burn, a Sky move an older build made, paid `ESCROW`, on a device that
 * opens with `device`. `run` runs the escrow, `release` pays it.
 */
async function escrowMove(
  direction: MoveDirection,
  { balances = {}, ...device }: Pick<WorldOptions, "backend" | "balances" | "routes"> = {},
) {
  const l1 = fakeL1(L1_START)
  const account = fakeAccount(l1, balances, () => L1_START.timeMs)
  const { source, destination } = sides(SKY_HOLDING, direction)
  const portal = destination.portal as Address
  const secret = account.salts({ nonce: NONCE, skyEscrow: ESCROW }).recipient
  const recipientCommitment = l1.commitment(secret, account.address)
  const burn: MoveBurn = {
    txHash: `0x${"b0".repeat(32)}`,
    timestampMs: L1_START.timeMs,
    withdrawalId: `0x${"1d".repeat(32)}`,
    amount: MOVE_AMOUNT,
    nonce: NONCE,
    recipientCommitment,
    skyEscrow: ESCROW,
  }
  const moveBurns: typeof account.moveBurns = async (bridge) => {
    const { burns, unread } = await account.moveBurns(bridge)
    return { burns: bridge.portal === source.portal ? [burn, ...burns] : burns, unread }
  }
  const holdings = [VAULT_HOLDING, SKY_HOLDING]
  const world = await moveWorld({ l1, account: { ...account, moveBurns }, holdings, ...device })
  return {
    world,
    burn,
    held: () => world.account.balance(destination),
    release: () => l1.release(source.portal as Address, burn.withdrawalId),
    run: (deposited: bigint) =>
      l1.escrowRun(ESCROW, { portal, recipientCommitment, assets: 97n, deposited }),
  }
}

describe("replayPass: a Sky move an older build ran through an escrow", () => {
  it.each(["in", "out"] as const)(
    "credits a fresh device the deposit of a move %s, once",
    async (direction) => {
      const { world, burn, held, release, run } = await escrowMove(direction)
      const released = await release()
      const ran = await run(90n)

      expect(await world.replay()).toEqual({ written: 1, unread: false, skipped: 0 })
      await world.settle()
      const [move] = (await world.moves.view.get()).records
      expect(move).toMatchObject({
        phase: "claimed",
        holdingId: SKY_HOLDING.id,
        direction,
        amount: MOVE_AMOUNT,
        assets: 97n,
        deposit: ran.deposit,
        l1: { releaseTx: released.txHash, depositTx: ran.txHash },
        replayedFrom: burn.txHash,
      })
      expect(await held()).toBe(90n)
      expect((await world.replay()).written).toBe(0)
      await world.settle()
      expect(await held()).toBe(90n)
    },
  )

  it("credits its own run, not a stranger's before its release, however late it ran", async () => {
    const { world, held, release, run } = await escrowMove("in")
    await run(1n)
    await release()
    for (let block = 0n; block < MOVE_SCAN_SPAN; block++) await world.l1.mine()
    await run(90n)

    await world.replay()
    await world.settle()
    expect(await held()).toBe(90n)
  })

  it("rebuilds a move whose escrow gave its DAI back as recovered", async () => {
    const { world, release } = await escrowMove("in")
    await release()
    await world.l1.escrowRecovery(ESCROW, SUSDS, TO)
    vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await world.replay()).toMatchObject({ written: 0, skipped: 1 })

    const back = await world.l1.escrowRecovery(ESCROW, DAI, TO)
    expect((await world.replay()).written).toBe(1)
    expect((await world.moves.view.get()).records).toMatchObject([
      { phase: "recovered", recoveredTo: TO, l1: { recoveryTx: back.txHash } },
    ])
  })

  it("writes no move while its escrow has not run, which this build can neither run nor recover", async () => {
    const { world, release, run } = await escrowMove("in")
    vi.spyOn(console, "warn").mockImplementation(() => {})
    // A stranger's run deploys the escrow before the release pays it.
    await run(1n)
    expect(await world.replay()).toEqual({ written: 0, unread: false, skipped: 1 })
    await release()
    expect(await world.replay()).toEqual({ written: 0, unread: false, skipped: 1 })
    expect((await world.moves.view.get()).records).toEqual([])

    await run(90n)
    expect((await world.replay()).written).toBe(1)
  })

  it("searches L1 for no release of a move whose escrow is not deployed", async () => {
    let searches = 0
    const { world, release } = await escrowMove("in", {
      routes: (routes) => ({
        ...routes,
        release: (...args) => (searches++, routes.release(...args)),
      }),
    })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await release()
    expect(await world.replay()).toEqual({ written: 0, unread: false, skipped: 1 })
    expect(searches).toBe(0)
  })

  it("fails the pass on a deposit that does not read, once it has read the later burns", async () => {
    const { world, release, run } = await escrowMove("in", {
      balances: { [DAI_PORTAL]: MOVE_AMOUNT },
    })
    await release()
    await run(90n)
    const { l1, account } = world
    const later = await world.service.add(VAULT_HOLDING.id, MOVE_AMOUNT, "op-1")
    await runVaultRoute(world, later, { assets: 97n, deposit: 98n })

    const fresh = await moveWorld({ l1, account, holdings: [VAULT_HOLDING, SKY_HOLDING] })
    l1.shortDepositReads = 1
    await expect(fresh.replay()).rejects.toMatchObject({ code: "move.routeUnread" })
    const holdingsOf = async () =>
      (await fresh.moves.view.get()).records.map((move) => move.holdingId).sort()
    expect(await holdingsOf()).toEqual([VAULT_HOLDING.id])

    expect((await fresh.replay()).written).toBe(1)
    expect(await holdingsOf()).toEqual([SKY_HOLDING.id, VAULT_HOLDING.id].sort())
  })

  it("reopens and credits a move the storage migration ended as failed", async () => {
    const backend = memoryBackend()
    const saved = {
      id: "wdraw-older",
      rail: "skyEscrow",
      escrow: { factory: TO, address: ESCROW, tip: 1n },
      holdingId: SKY_HOLDING.id,
      direction: "in" as const,
      amount: MOVE_AMOUNT,
      nonce: NONCE,
      recipientCommitment: `0x${"0c".repeat(32)}` as const,
      scanFrom: L1_START.number,
      phase: "burned" as const,
      startTime: 1_234,
    } satisfies MoveRecord & Record<string, unknown>
    backend.entries.set(`acct/moves/${saved.id}`, encodeRecord(saved))
    backend.entries.set("acct/meta/moves", "3")
    const { world, held, release, run } = await escrowMove("in", { backend })
    expect(await world.read(saved.id)).toMatchObject({ phase: "failed" })
    await release()
    await run(90n)

    await world.replay()
    await world.settle()
    const records = (await world.moves.view.get()).records
    expect(records).toMatchObject([{ id: saved.id, startTime: 1_234, phase: "claimed" }])
    expect(await held()).toBe(90n)
  })
})

/**
 * The device `first` moved on, opened by a build that binds moves to their release, after an older
 * build saved `saved` over each move's record. The older build kept its moves at version 2.
 */
async function upgraded(backend: MemoryBackend, first: MoveWorld, saved: readonly MoveRecord[]) {
  for (const record of saved) backend.entries.set(`acct/moves/${record.id}`, encodeRecord(record))
  backend.entries.set("acct/meta/moves", "2")
  return moveWorld({ backend, l1: first.l1, account: first.account })
}

// An older build took the first deposit L1 showed after a burn as the move's own (ZKM-1969), and may
// have claimed a stranger's.
describe("replayPass: a move an older build bound to no release", () => {
  const device = async () => {
    const backend = memoryBackend()
    const first = await moveWorld({ backend })
    const move = await first.service.add(VAULT, MOVE_AMOUNT, "op-1")
    return { backend, first, move }
  }
  /** The record an older build saved of `move`, closed on `deposit` from `txHash`. */
  const closedOn = (
    move: MoveRecord,
    { txHash, deposit }: { txHash: `0x${string}`; deposit: NonNullable<MoveRecord["deposit"]> },
    assets: bigint,
  ): MoveRecord => ({
    ...move,
    ...{ rail: "executor", destination: VAULT_PORTAL },
    phase: "claimed",
    assets,
    deposit,
    l1: { depositTx: txHash },
    endTime: 1_234,
  })
  /** A stranger's deposit to `move`'s commitment. */
  const dusted = (world: MoveWorld, move: MoveRecord) =>
    world.l1.deposit(VAULT_PORTAL, move.recipientCommitment, 1n)

  it("claims its own run's deposit in place of a stranger's before its release", async () => {
    const { backend, first, move } = await device()
    const dust = await dusted(first, move)
    const made = await runVaultRoute(first, move, RAN)
    const world = await upgraded(backend, first, [closedOn(move, dust, 1n)])
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", rebind: true })

    await world.replay()
    const rebound = await world.read(move.id)
    expect(rebound).toMatchObject({ phase: "depositSeen", assets: 97n, deposit: made.deposit })
    expect(rebound).not.toHaveProperty("rebind")
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", deposit: made.deposit })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(90n)
  })

  it("keeps a move whose deposit is its own run's, as it was closed", async () => {
    const { backend, first, move } = await device()
    await dusted(first, move)
    const made = await runVaultRoute(first, move, RAN)
    const closed = closedOn(move, made, 97n)
    const world = await upgraded(backend, first, [closed])

    await world.replay()
    await world.settle()
    expect(await world.read(move.id)).toEqual(closed)
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(0n)
  })

  it("opens again a move whose own deposit a lagging node leaves out, and claims it later", async () => {
    const { backend, first, move } = await device()
    const dust = await dusted(first, move)
    const made = await runVaultRoute(first, move, RAN)
    const world = await upgraded(backend, first, [closedOn(move, dust, 1n)])
    world.l1.shortDepositReads = 1

    await world.replay()
    const reopened = await world.read(move.id)
    expect(reopened).toMatchObject({ phase: "burned", releasedIn: { txHash: made.txHash } })
    for (const gone of ["deposit", "endTime", "assets", "rebind"])
      expect(reopened).not.toHaveProperty(gone)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", deposit: made.deposit })
  })

  it("stays flagged through a read that misses its release, and claims its run's on a later pass", async () => {
    const { backend, first, move } = await device()
    const dust = await dusted(first, move)
    const made = await runVaultRoute(first, move, RAN)
    const closed = { ...closedOn(move, dust, 1n), rebind: true as const }
    const world = await upgraded(backend, first, [closed])
    world.l1.unspentReads = 1

    await world.replay()
    await world.settle()
    expect(await world.read(move.id)).toEqual(closed)
    await world.replay()
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", deposit: made.deposit })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(90n)
  })

  it("claims nothing of a stranger's deposit before its release, and claims its run's after", async () => {
    const { backend, first, move } = await device()
    const bare = await dusted(first, move)
    const { endTime: _end, ...seen } = closedOn(move, bare, 1n)
    const world = await upgraded(backend, first, [{ ...seen, phase: "depositSeen" }])

    await world.replay()
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "depositSeen", rebind: true })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(0n)
    const made = await runVaultRoute(world, move, RAN)
    await world.replay()
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", deposit: made.deposit })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(90n)
  })

  it("claims nothing of a stranger's deposit an older build saw, and claims its run's once rebound", async () => {
    const { backend, first, move } = await device()
    const bare = await dusted(first, move)
    const made = await runVaultRoute(first, move, RAN)
    const { endTime: _end, ...seen } = closedOn(move, bare, 97n)
    const world = await upgraded(backend, first, [{ ...seen, phase: "depositSeen" }])

    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "depositSeen", deposit: bare.deposit })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(0n)
    await world.replay()
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", deposit: made.deposit })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(90n)
  })
})
