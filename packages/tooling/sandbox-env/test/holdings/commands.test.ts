// The `holdings` commands over the engine's fakes: what each returns and leaves in the stores.
import { createPace } from "@obsidion/core/cadence"
import type { SkyEscrowHolding } from "@obsidion/core/oxide"
import {
  bindRail,
  createMoveStore,
  createWithdrawals,
  executorRoutes,
  memoryBackend,
  memoryStore,
  openDatabase,
  TxInFlightError,
  type MoveRecord,
  type MovesAccount,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"
import { describe, expect, it, onTestFinished } from "vitest"
import {
  DAI_PORTAL,
  fakeAccount,
  fakeEscrowRoutes,
  fakeL1,
  FEED,
  frontAccount,
  SKY_HOLDING,
  SKY_VIEW,
  SUSDS,
  SUSDS_PORTAL,
} from "../../../../front-core/test/services/moves/fixtures"
import { L1_START, olderSkyMove } from "../../../../front-core/test/services/moves/moveWorld"
import {
  listHoldings,
  listMoves,
  moveState,
  readBalances,
  recoverMove,
  settledMove,
  startMove,
  startVaultSwap,
} from "../../scripts/holdings/commands"
import { startSession } from "../../scripts/holdings/session"

const HOLDING: SkyEscrowHolding = {
  ...SKY_HOLDING,
  kind: "yield",
  l2Token: SKY_HOLDING.held.l2Token,
  terms: "erc4626",
  conversion: "DaiUsds",
}
const SKY = HOLDING.id
const TO = `0x${"0d".repeat(20)}` as Address
/** One DAI: the executor's tips take whole DAI. */
const DAI = 10n ** 18n

/** An account whose burn is mined, yet reports as a send whose outcome it never read. */
const unsure = (account: MovesAccount): MovesAccount => ({
  ...account,
  burn: async (...burn) => {
    throw new TxInFlightError((await account.burn(...burn)).txHash, "no receipt")
  },
})

/**
 * A session over the fakes, on the rails a sandbox session binds. `older` seeds a Sky escrow move
 * an older build started before the session opens.
 */
async function world(
  listed: readonly string[] = [SKY],
  wrap = (a: MovesAccount) => a,
  { older = false } = {},
) {
  const l1 = fakeL1(L1_START)
  const now = () => L1_START.timeMs
  // Signalled: a task's pass waits for the test's wake, never a timer.
  const pace = createPace({ signalled: true })
  const db = openDatabase(memoryBackend())
  const withdrawals = createWithdrawals({ db, now })
  const routes = fakeEscrowRoutes(l1)
  // The fake account claims only the deposits whose commitment the fake L1 stubbed.
  const executor: ReturnType<typeof executorRoutes> = {
    ...executorRoutes({ l1: l1.client, eth: { feed: FEED } }),
    commitment: async (secret, recipient) => l1.commitment(secret, recipient),
  }
  const account = fakeAccount(l1, { [DAI_PORTAL]: 1_000n * DAI, [SUSDS_PORTAL]: 500n * DAI }, now)
  const clock = { now: L1_START.timeMs }
  const seeded = older
    ? await olderSkyMove({ l1, account, moves: createMoveStore(db), withdrawals, clock })
    : undefined
  const session = await startSession({
    now,
    pace,
    db,
    withdrawals,
    ports: {
      // As `holdingRails` binds them: Sky on the executor, then its escrow rail for older moves.
      rails: memoryStore([
        bindRail({ routes: executor, holdings: [SKY_VIEW], listed: new Set(listed) }),
        bindRail({ routes, holdings: [SKY_HOLDING], listed: new Set(listed) }),
      ]).readonly,
      account: wrap(frontAccount(account, withdrawals, now)),
    },
    tasks: [],
    served: { main: HOLDING.base, holdings: { holdings: [HOLDING], rejected: [] }, listed },
    scope: "sandbox:account",
    l1: l1.client,
    token: routes.token,
  })
  onTestFinished(() => session.close())
  const withdrawalId = async (move: MoveRecord) =>
    move.withdrawalId ?? (await withdrawals.get(move.withdrawalLocalId ?? ""))?.withdrawalId
  /** Runs the move's route as a relayer would, then lets the session's tasks see it. */
  const relay = async (move: MoveRecord, assets: bigint, deposited: bigint) => {
    const spent = await withdrawalId(move)
    if (!spent) throw new Error(`move ${move.id} has no withdrawal id`)
    const source = move.direction === "in" ? HOLDING.base : HOLDING.held
    await l1.executorRun(move.direction, move.recipientCommitment, {
      assets: [assets],
      deposited,
      release: { portal: source.portal as Address, withdrawalId: spent },
      held: { vault: SUSDS, portal: SUSDS_PORTAL },
    })
    pace.wake()
  }
  return { l1, session, relay, withdrawalId, older: seeded }
}

describe("the holdings commands", () => {
  it("lists the served holding, open to moves in, and reads the account's balances", async () => {
    const { session } = await world()
    expect(await listHoldings(session)).toMatchObject([{ id: SKY, exitOnly: false }])
    expect(await readBalances(session)).toMatchObject({
      main: 1_000n * DAI,
      holdings: [{ line: { id: SKY }, shares: 500n * DAI }],
    })
    await expect(readBalances(session, "fea-none")).rejects.toMatchObject({
      code: "holding.noRoute",
    })
  })

  it("moves funds in and back out: pending once burned, done and counted once the route ran", async () => {
    const { session, relay } = await world()
    const quote = await session.quote(SKY, "in", 400n * DAI).read()
    const move = await startMove(session, "in", SKY, 400n * DAI, quote)
    const state = moveState(session, move.id)
    expect(state.get()).toBe("pending")

    await relay(move, quote.routed, quote.expectedOut)
    expect((await settledMove(session, move.id)).phase).toBe("claimed")
    expect(state.get()).toBe("done")
    const shares = 500n * DAI + quote.expectedOut
    expect(await readBalances(session, SKY)).toMatchObject({
      main: 600n * DAI,
      holdings: [{ shares }],
    })

    const back = await session.quote(SKY, "out", 200n * DAI).read()
    const out = await startMove(session, "out", SKY, 200n * DAI, back)
    await relay(out, back.routed, back.expectedOut)
    await settledMove(session, out.id)
    expect(await readBalances(session, SKY)).toMatchObject({
      main: 600n * DAI + back.expectedOut,
      holdings: [{ shares: shares - 200n * DAI }],
    })
  })

  it("takes no funds into a holding the profile stops listing, and still lets its shares out", async () => {
    const { session, relay } = await world([])
    expect(await listHoldings(session)).toMatchObject([{ id: SKY, exitOnly: true }])
    await expect(startMove(session, "in", SKY, 100n * DAI)).rejects.toMatchObject({
      code: "move.exitOnly",
    })
    const back = await session.quote(SKY, "out", 500n * DAI).read()
    const out = await startMove(session, "out", SKY, 500n * DAI, back)
    await relay(out, back.routed, back.expectedOut)
    await settledMove(session, out.id)
    expect(await readBalances(session, SKY)).toMatchObject({ holdings: [] })
  })

  it("refuses a swap of a holding into itself and burns nothing", async () => {
    const { session } = await world()
    await expect(startVaultSwap(session, SKY, SKY, 100n * DAI)).rejects.toMatchObject({
      code: "move.noVaultSwap",
    })
    expect(await readBalances(session, SKY)).toMatchObject({ holdings: [{ shares: 500n * DAI }] })
  })

  it("follows a move whose burn was sent with its outcome unread, until it settles", async () => {
    const { session, relay } = await world([SKY], unsure)
    const quote = await session.quote(SKY, "in", 400n * DAI).read()
    const move = await startMove(session, "in", SKY, 400n * DAI, quote)
    expect(move.phase).toBe("burning")
    await relay(move, quote.routed, quote.expectedOut)
    expect((await settledMove(session, move.id)).phase).toBe("claimed")
  })

  it("closes only once the replay's read of the account ended", async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let reading = 0
    const slow = (account: MovesAccount): MovesAccount => ({
      ...account,
      moveBurns: async (...read) => {
        reading++
        await held
        return account.moveBurns(...read).finally(() => reading--)
      },
    })
    const { session } = await world([SKY], slow)
    let ended = false
    const closed = session.close().then(() => (ended = true))
    await new Promise(setImmediate)
    expect([reading > 0, ended]).toEqual([true, false])
    release()
    await closed
    expect(reading).toBe(0)
  })

  it("lists an older build's move with where it stands, and recovers its stalled escrow", async () => {
    const {
      session,
      l1,
      withdrawalId,
      older: move,
    } = await world([SKY], undefined, {
      older: true,
    })
    if (!move) throw new Error("no older move")
    expect(await listMoves(session)).toMatchObject([
      { move: { id: move.id }, state: { kind: "pending" } },
    ])

    const spent = await withdrawalId(move)
    if (!spent) throw new Error("the burn has no withdrawal id")
    await l1.release(HOLDING.base.portal as Address, spent)
    await l1.fund(l1.escrowFor(move.nonce), 97n)
    const txHash = await recoverMove(session, move.id, TO)
    expect(await settledMove(session, move.id)).toMatchObject({
      phase: "recovered",
      recoveredTo: TO,
      l1: { recoveryTx: txHash },
    })
    expect(await listMoves(session)).toMatchObject([{ state: { kind: "recovered" } }])
  })
})
