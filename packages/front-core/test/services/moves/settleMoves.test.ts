// @vitest-environment node
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { describe, expect, it, vi } from "vitest"
import { settlePass } from "../../../src/core/services/moves/settleMoves"
import { MOVE_SCAN_MARGIN, MOVE_SCAN_SPAN } from "../../../src/engine/moves/moveScanCursor"
import type { MoveStore } from "../../../src/engine/moves/moves"
import { WITHDRAWAL_SUBMIT_TIMEOUT_MS } from "../../../src/engine/withdrawals/withdrawals"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { selectActivity, selectHome } from "../../../src/engine/feed/activityFeed"
import { feedOf } from "../../engine/feedFixtures"
import {
  DAI_PORTAL,
  fakeAccount,
  fakeL1,
  SKY_HOLDING,
  VAULT_HOLDING,
  VAULT_PORTAL,
} from "./fixtures"
import {
  heldMove,
  L1_START,
  moveWorld,
  releaseMove,
  runRoute,
  runVaultRoute,
  strangerRun,
  type MoveWorld,
} from "./moveWorld"

const SKY = SKY_HOLDING.id
const STRANGER = `0x${"5e".repeat(20)}` as const

/** Mines `n` empty blocks. */
async function mine(world: Pick<MoveWorld, "l1">, n: number) {
  for (let i = 0; i < n; i++) await world.l1.mine()
}

describe("settlePass", () => {
  it("carries a move in and back out on the escrow rail, claiming each deposit once", async () => {
    const world = await moveWorld()
    const { service, account, settle, read } = world
    const into = await service.add(SKY, 100n, "op-in")
    expect(into).toMatchObject({ phase: "burned", quote: { routed: 96n, withdrawalFee: 1n } })
    expect(await account.balance(SKY_HOLDING.base)).toBe(900n)

    await settle()
    expect((await read(into.id)).phase).toBe("burned")

    const { made } = await runRoute(world, into, { assets: 97n, deposit: 90n })
    await settle()
    expect(await read(into.id)).toMatchObject({
      phase: "claimed",
      assets: 97n,
      deposit: { amount: 90n },
      l1: { depositTx: made.txHash },
      endTime: world.clock.now,
    })
    await settle()
    expect(await account.balance(SKY_HOLDING.held)).toBe(90n)

    const out = await service.withdraw(SKY, 90n, "op-out")
    await runRoute(world, out, { assets: 95n, deposit: 94n })
    await settle()
    expect(await read(out.id)).toMatchObject({ phase: "claimed", assets: 95n })
    expect(await account.balance(SKY_HOLDING.held)).toBe(0n)
    expect(await account.balance(SKY_HOLDING.base)).toBe(994n)
  })

  it("reads the balance again only once the claim is recorded, so its funds count once", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    await runRoute(world, move, { assets: 97n, deposit: 90n })
    const seen: string[] = []
    const refreshBalance = async () => void seen.push((await world.read(move.id)).phase)
    await settlePass({ ...world.deps, refreshBalance }, world.ports, new AbortController().signal)
    expect(seen).toEqual(["claimed"])
  })

  it("finds a run a reorg moved behind the last head, since the cursor keeps the margin", async () => {
    let hidden = true
    const world = await moveWorld({
      routes: (routes) => ({
        ...routes,
        outcome: async (...args) => (hidden ? undefined : routes.outcome(...args)),
      }),
    })
    const move = await world.service.add(SKY, 100n, "op-1")
    const { made } = await runRoute(world, move, { assets: 97n, deposit: 90n, gap: 100 })
    await mine(world, 10)
    const head = world.l1.head()

    await world.settle()
    const searched = await world.read(move.id)
    expect(searched).toMatchObject({ phase: "burned", scannedTo: head - MOVE_SCAN_MARGIN })
    expect(searched.releasedIn).toBeDefined()
    expect(searched.scannedTo).toBeLessThan(made.blockNumber)

    hidden = false
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed" })
  })

  it("commits a move's release and its cursor together or not at all", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    // The run lands past the first span, so the pass that sees the release records a cursor.
    const gap = Number(MOVE_SCAN_SPAN + MOVE_SCAN_MARGIN)
    await runRoute(world, move, { assets: 97n, deposit: 90n, gap })
    const { moves } = world.deps
    // The pass's write stops at the cursor, as a crash between the two writes would.
    const crashing: MoveStore = {
      ...moves,
      apply: (id, event, w) =>
        event.type === "scanned" ? Promise.reject(new Error("crash")) : moves.apply(id, event, w),
    }
    const crashed = { ...world.deps, refreshBalance: async () => undefined, moves: crashing }
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await settlePass(crashed, world.ports, new AbortController().signal)
    expect(await world.read(move.id)).toMatchObject({ phase: "burned" })
    expect((await world.read(move.id)).scannedTo).toBeUndefined()
    expect((await world.read(move.id)).releasedIn).toBeUndefined()

    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "burned",
      releasedIn: { logIndex: 0 },
      scannedTo: move.scanFrom + MOVE_SCAN_SPAN - 1n,
    })
  })

  it("searches a move older than one span a span a pass until it finds the run", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    await mine(world, 2 * Number(MOVE_SCAN_SPAN) + 5)
    await runRoute(world, move, { assets: 97n, deposit: 90n })
    await mine(world, Number(MOVE_SCAN_MARGIN))

    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "burned",
      scannedTo: move.scanFrom + MOVE_SCAN_SPAN - 1n,
    })
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "burned",
      scannedTo: move.scanFrom + 2n * MOVE_SCAN_SPAN - 1n,
    })
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed" })
  })

  it.each([
    { during: "withdrawalSpent", phase: "burned" },
    { during: "release", phase: "burned" },
    { during: "outcome", phase: "depositSeen" },
  ] as const)(
    "reads and claims nothing more once the pass's signal aborts during $during",
    async ({ during, phase }) => {
      const aborting = new AbortController()
      /** The reads that answered after the abort. */
      const late: string[] = []
      const watched =
        <A extends unknown[], T>(name: string, read: (...args: A) => Promise<T>) =>
        async (...args: A) => {
          const aborted = aborting.signal.aborted
          const value = await read(...args)
          if (aborted) late.push(name)
          if (name === during) aborting.abort()
          return value
        }
      const world = await moveWorld({
        routes: (routes) => ({
          ...routes,
          withdrawalSpent: watched("withdrawalSpent", routes.withdrawalSpent),
          release: watched("release", routes.release),
          outcome: watched("outcome", routes.outcome),
        }),
      })
      const move = await world.service.add(SKY, 100n, "op-1")
      await runRoute(world, move, { assets: 97n, deposit: 90n })

      await expect(settlePass(world.deps, world.ports, aborting.signal)).rejects.toMatchObject({
        name: "AbortError",
      })
      expect(late).toEqual([])
      expect(await world.read(move.id)).toMatchObject({ phase })
      expect(await world.account.balance(SKY_HOLDING.held)).toBe(0n)
    },
  )

  it("spends a fixed number of reads per open move, and reads a route and the head once a pass", async () => {
    const calls: Record<string, number> = {}
    const counted = <T extends object>(routes: T): T =>
      Object.fromEntries(
        Object.entries(routes).map(([name, member]) => [
          name,
          typeof member !== "function"
            ? member
            : (...args: unknown[]) => {
                calls[name] = (calls[name] ?? 0) + 1
                return member(...args)
              },
        ]),
      ) as T
    const world = await moveWorld({ routes: counted })
    const waiting = await world.service.add(SKY, 100n, "op-1")
    const ran = [
      await world.service.add(SKY, 100n, "op-2"),
      await world.service.add(SKY, 100n, "op-3"),
    ]
    for (const move of ran) await runRoute(world, move, { assets: 97n, deposit: 90n })
    for (const key of Object.keys(calls)) delete calls[key]

    await world.settle()
    // Waiting: whether it is released. Run: that, its release, and its run with its deposit. Each
    // claim also computes the commitment its deposit opens to, which reads nothing.
    expect(calls).toEqual({
      head: 1,
      read: 1,
      withdrawalSpent: 3,
      release: 2,
      outcome: 2,
      commitment: 2,
    })
    expect((await world.read(waiting.id)).phase).toBe("burned")
    for (const move of ran) expect((await world.read(move.id)).phase).toBe("claimed")
  })
})

// Anyone can fund and run a move's escrow, any number of times, or deposit to its commitment: only
// its own release's run and the deposit that run makes are the move's (ZKM-2143, ZKM-1969).
describe("a move's own run and deposit", () => {
  it("claims the run its release paid for, not a stranger's run of its escrow before or after it", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    await strangerRun(world, move, 1n)
    await releaseMove(world, move)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "burned" })
    expect(await world.account.balance(SKY_HOLDING.held)).toBe(0n)

    const { made } = await runRoute(world, move, { assets: 97n, deposit: 90n })
    await strangerRun(world, move, 2n)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "claimed",
      assets: 97n,
      deposit: made.deposit,
      l1: { depositTx: made.txHash },
    })
    expect(await world.account.balance(SKY_HOLDING.held)).toBe(90n)
  })

  // A reorg can drop the release and mine it again later, past a stranger's run of the escrow.
  it("reads a release again where a reorg moved it, so a run before its new place is not the move's", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    const first = await releaseMove(world, move)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ releasedIn: { txHash: first.txHash } })

    world.l1.reorg(first.txHash)
    await strangerRun(world, move, 2n)
    const again = await releaseMove(world, move)
    const { made } = await runRoute(world, move, { assets: 97n, deposit: 90n })
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "claimed",
      releasedIn: { txHash: again.txHash },
      deposit: made.deposit,
    })
  })

  it("claims the deposit its run made, not one a stranger made to its commitment", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    const portal = SKY_HOLDING.held.portal as typeof DAI_PORTAL
    await world.l1.deposit(portal, move.recipientCommitment, 5n)
    await releaseMove(world, move)
    await world.l1.deposit(portal, move.recipientCommitment, 6n)
    const { made } = await runRoute(world, move, { assets: 97n, deposit: 90n })
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", deposit: made.deposit })
    expect(await world.account.balance(SKY_HOLDING.held)).toBe(90n)
  })

  it("claims the deposit a vault move's release made, not one a stranger made to its commitment", async () => {
    const amount = 1_000n * 10n ** 18n
    const world = await moveWorld({ rail: "executor", balances: { [DAI_PORTAL]: amount } })
    const move = await world.service.add(VAULT_HOLDING.id, amount, "op-1")
    await world.l1.deposit(VAULT_PORTAL, move.recipientCommitment, 5n)
    const made = await runVaultRoute(world, move, { assets: 900n, deposit: 900n })
    await world.l1.deposit(VAULT_PORTAL, move.recipientCommitment, 6n)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "claimed",
      assets: 900n,
      deposit: made.deposit,
    })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(900n)
  })

  // The stranger's tx deposits around the release and forges a recovery of it with a portal of its
  // own. A node behind the chain can leave the deposit out of a pass's read.
  it("claims a vault move's own deposit when a stranger wraps its release in a tx of their own", async () => {
    const amount = 1_000n * 10n ** 18n
    const world = await moveWorld({ rail: "executor", balances: { [DAI_PORTAL]: amount } })
    const move = await world.service.add(VAULT_HOLDING.id, amount, "op-1")
    const made = await runVaultRoute(world, move, {
      assets: 900n,
      deposit: 900n,
      ahead: 1n,
      forged: STRANGER,
      behind: 2n,
    })
    world.l1.shortDepositReads = 1
    await world.settle()
    expect((await world.read(move.id)).phase).toBe("burned")
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "claimed",
      assets: 900n,
      deposit: made.deposit,
    })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(900n)
  })
})

describe("a deposit's claim", () => {
  it("waits for a deposit's message to reach L2 without failing the pass or the other claims", async () => {
    const world = await moveWorld()
    const late = await world.service.add(SKY, 100n, "op-1")
    const landed = await world.service.add(SKY, 100n, "op-2")
    const { made } = await runRoute(world, late, { assets: 97n, deposit: 90n })
    await runRoute(world, landed, { assets: 97n, deposit: 90n })
    world.l1.inTransit.add(made.deposit.messageKey)

    await world.settle()
    expect(await world.read(late.id)).toMatchObject({ phase: "depositSeen" })
    expect(await world.read(landed.id)).toMatchObject({ phase: "claimed" })

    world.l1.inTransit.delete(made.deposit.messageKey)
    await world.settle()
    expect(await world.read(late.id)).toMatchObject({ phase: "claimed" })
    expect(await world.account.balance(SKY_HOLDING.held)).toBe(180n)
  })

  it("leaves a deposit with no message key, claimed before its message is on L2, for the next pass", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const world = await moveWorld()
    const early = await world.service.add(SKY, 100n, "op-1")
    const other = await world.service.add(SKY, 100n, "op-2")
    const { made } = await runRoute(world, early, { assets: 97n, deposit: 90n })
    await runRoute(world, other, { assets: 97n, deposit: 90n })
    // As an older build's record carries it: the deposit seen, its message key not kept.
    const { messageKey, ...deposit } = made.deposit
    await world.moves.apply(early.id, { type: "depositSeen", txHash: made.txHash, deposit })
    world.l1.inTransit.add(messageKey)

    await world.settle()
    expect(await world.read(early.id)).toMatchObject({ phase: "depositSeen" })
    expect(await world.read(other.id)).toMatchObject({ phase: "claimed" })

    world.l1.inTransit.delete(messageKey)
    await world.settle()
    expect(await world.read(early.id)).toMatchObject({ phase: "claimed" })
  })

  it("fails the pass when the head, every move's read, cannot be read", async () => {
    let down: Error | undefined
    const world = await moveWorld({
      routes: (routes) => ({
        ...routes,
        head: () => (down ? Promise.reject(down) : routes.head()),
      }),
    })
    await world.service.add(SKY, 100n, "op-1")
    down = new Error("rpc down")
    await expect(world.settle()).rejects.toBe(down)
  })

  it("leaves a move whose claim faults for the next pass, and settles the others", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const first = await moveWorld()
    const fault = new Error("the claim faulted")
    let faulty: bigint | undefined
    const world = await moveWorld({
      l1: first.l1,
      account: {
        ...first.account,
        claim: async (bridge, deposit, signal) => {
          if (deposit.inboxIndex === faulty) throw fault
          return first.account.claim(bridge, deposit, signal)
        },
      },
    })
    const broken = await world.service.add(SKY, 100n, "op-1")
    const sound = await world.service.add(SKY, 100n, "op-2")
    const { made } = await runRoute(world, broken, { assets: 97n, deposit: 90n })
    await runRoute(world, sound, { assets: 97n, deposit: 90n })
    faulty = made.deposit.inboxIndex

    await world.settle()
    expect(await world.read(broken.id)).toMatchObject({ phase: "depositSeen" })
    expect(await world.read(sound.id)).toMatchObject({ phase: "claimed" })

    faulty = undefined
    await world.settle()
    expect(await world.read(broken.id)).toMatchObject({ phase: "claimed" })
  })
})

/** The two-key account a backup passkey add moves the wallet to from the fake's one-key account. */
const TWO_KEY = AztecAddress.fromBigIntUnsafe(0xb2n)

/**
 * A device whose one-key session burned a move into Savings, then switched to the two-key account
 * before the move's deposit landed. `movedFrom.registered` says whether its PXE holds the one-key
 * account yet.
 */
async function switchedMove(registered: boolean) {
  const backend = memoryBackend()
  const oneKey = await moveWorld({ backend })
  const move = await oneKey.service.add(SKY, 100n, "op-1")
  const movedFrom = { account: oneKey.account, registered }
  const now = () => oneKey.clock.now
  const balances = { [DAI_PORTAL]: 1_000n }
  const twoKey = fakeAccount(oneKey.l1, balances, now, { address: TWO_KEY, movedFrom })
  const world = await moveWorld({ backend, l1: oneKey.l1, account: twoKey })
  await runRoute(world, move, { assets: 97n, deposit: 90n })
  return { oneKey: oneKey.account, world, move, movedFrom }
}

describe("a move burned before a backup passkey add switched the account", () => {
  it("is claimed for the one-key account its deposit opens to", async () => {
    const { oneKey, world, move } = await switchedMove(true)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed", deposit: { amount: 90n } })
    expect(await oneKey.balance(SKY_HOLDING.held)).toBe(90n)
    expect(await world.account.balance(SKY_HOLDING.held)).toBe(0n)
  })

  it("claims the two-key account's own move for it while its PXE does not hold the one-key account", async () => {
    const l1 = fakeL1(L1_START)
    const movedFrom = { account: fakeAccount(l1), registered: false }
    const now = () => L1_START.timeMs
    const balances = { [DAI_PORTAL]: 1_000n }
    const twoKey = fakeAccount(l1, balances, now, { address: TWO_KEY, movedFrom })
    const world = await moveWorld({ l1, account: twoKey })
    const own = await world.service.add(SKY, 100n, "op-1")
    await runRoute(world, own, { assets: 97n, deposit: 90n })
    await world.settle()
    expect(await world.read(own.id)).toMatchObject({ phase: "claimed" })
    expect(await twoKey.balance(SKY_HOLDING.held)).toBe(90n)
  })

  it("waits until the device's PXE holds the one-key account, then is claimed for it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    // A device with no record of the add learns the one-key account from the account's record.
    const { oneKey, world, move, movedFrom } = await switchedMove(false)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "depositSeen" })

    movedFrom.registered = true
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed" })
    expect(await oneKey.balance(SKY_HOLDING.held)).toBe(90n)
  })
})

describe("a move whose burn never went out", () => {
  it("ends dropped when the burn is refused before its record is seeded", async () => {
    const world = await moveWorld({ burns: "refused" })
    await expect(world.service.add(SKY, 100n, "op-1")).rejects.toThrow()
    const [move] = (await world.moves.view.get()).records
    expect(move).toMatchObject({ phase: "dropped", endTime: world.clock.now })
    expect(await world.moves.open()).toEqual([])
  })

  it("stays burning while its record may still be seeded, then ends dropped", async () => {
    const world = await moveWorld()
    const sent = await world.service.add(SKY, 100n, "op-1")
    // Saved, then the tab closed before the burn's record was seeded.
    const { phase, l1, ...built } = sent
    const id = "wdraw_unseeded"
    const record = { ...built, id, withdrawalLocalId: id, quote: sent.quote ?? built.quote! }
    await world.moves.apply(id, { type: "built", record })
    // A later tab runs the wallet now.
    world.tab.activeSince = record.startTime + 1

    world.clock.now += WITHDRAWAL_SUBMIT_TIMEOUT_MS - 1
    await world.settle()
    expect((await world.read(id)).phase).toBe("burning")
    world.clock.now += 1
    await world.settle()
    expect(await world.read(id)).toMatchObject({ phase: "dropped", endTime: world.clock.now })
  })

  it("fails with its burn when the burn's record failed", async () => {
    const world = await moveWorld({ burns: "failed" })
    await expect(world.service.add(SKY, 100n, "op-1")).rejects.toThrow()
    const [built] = (await world.moves.view.get()).records
    expect(built?.phase).toBe("burning")
    await world.settle()
    expect(await world.read(built?.id ?? "")).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.failed" },
    })
  })
})

describe("a move whose burn this tab is still sending", () => {
  it("stays burning while its burn waits behind a background proof past the drop time, then claims", async () => {
    const { world, move, adding, free } = await heldMove()

    world.clock.now += WITHDRAWAL_SUBMIT_TIMEOUT_MS
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "burning" })
    const feed = feedOf({ moves: [...(await world.moves.view.get()).records] })
    const moving = { id: `move:${move.id}`, pending: true, state: { kind: "proving" } }
    expect(feed.savings.items).toMatchObject([moving])
    expect(selectActivity(feed.items, "Pending")).toMatchObject([moving])
    expect(selectHome(feed).feed).toMatchObject([moving])

    free()
    const sent = await adding
    expect(sent).toMatchObject({ id: move.id, phase: "burned" })
    await runRoute(world, sent, { assets: 97n, deposit: 90n })
    await world.settle()
    expect(await world.read(sent.id)).toMatchObject({ phase: "claimed", deposit: { amount: 90n } })
    expect(await world.account.balance(SKY_HOLDING.base)).toBe(900n)
    expect(await world.account.balance(SKY_HOLDING.held)).toBe(90n)
  })
})
