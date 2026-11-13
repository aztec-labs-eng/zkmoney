// The `holdings` commands over the engine's fakes: what each returns and leaves in the stores.
import { createPace } from "@obsidion/core/cadence"
import type { SkyEscrowHolding, SpotHolding } from "@obsidion/core/oxide"
import {
  bindRail,
  createWithdrawals,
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
  frontAccount,
  SKY_HOLDING,
  SUSDS_PORTAL,
  VAULT_HOLDING,
} from "../../../../front-core/test/services/moves/fixtures"
import { L1_START, runRoute } from "../../../../front-core/test/services/moves/moveWorld"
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
import { listedHoldings } from "../../scripts/holdings/served"
import { startSession } from "../../scripts/holdings/session"

const HOLDING: SkyEscrowHolding = {
  ...SKY_HOLDING,
  kind: "yield",
  l2Token: SKY_HOLDING.held.l2Token,
  terms: "erc4626",
  conversion: "DaiUsds",
}
const SKY = HOLDING.id
const WETH: SpotHolding = {
  ...VAULT_HOLDING,
  id: "invest-weth-sandbox",
  kind: "spot",
  terms: "none",
  conversion: "UniswapV3",
  spot: {
    price: { kind: "chainlink", feed: `0x${"fe".repeat(20)}` },
    path: [],
    maxSlippageBps: 200,
  },
}
const TO = `0x${"0d".repeat(20)}` as Address

/** An account whose burn is mined, yet reports as a send whose outcome it never read. */
const unsure = (account: MovesAccount): MovesAccount => ({
  ...account,
  burn: async (...burn) => {
    throw new TxInFlightError((await account.burn(...burn)).txHash, "no receipt")
  },
})

async function world(
  listed: readonly string[] = [SKY],
  wrap = (a: MovesAccount) => a,
  invest?: readonly string[],
) {
  const l1 = fakeL1(L1_START)
  const now = () => L1_START.timeMs
  // Signalled: a task's pass waits for the test's wake, never a timer.
  const pace = createPace({ signalled: true })
  const db = openDatabase(memoryBackend())
  const withdrawals = createWithdrawals({ db, now })
  const routes = fakeEscrowRoutes(l1)
  const account = fakeAccount(l1, { [DAI_PORTAL]: 1_000n, [SUSDS_PORTAL]: 500n }, now)
  const session = await startSession({
    now,
    pace,
    db,
    withdrawals,
    ports: {
      rails: memoryStore([
        // WETH's id on the escrow rail too: a route that would burn, so only the CLI refuses a sell.
        bindRail({
          routes,
          holdings: [SKY_HOLDING, { ...SKY_HOLDING, id: WETH.id }],
          listed: new Set(listed),
        }),
      ]).readonly,
      account: wrap(frontAccount(account, withdrawals, now)),
    },
    tasks: [],
    served: {
      main: HOLDING.base,
      holdings: { holdings: [HOLDING, WETH], rejected: [] },
      listed,
      invest,
    },
    scope: "sandbox:account",
    l1: l1.client,
    token: routes.token,
  })
  onTestFinished(() => session.close())
  const withdrawalId = async (move: MoveRecord) =>
    move.withdrawalId ?? (await withdrawals.get(move.withdrawalLocalId ?? ""))?.withdrawalId
  /** Runs the move's route as a relayer would, then lets the session's tasks see it. */
  const relay = async (move: MoveRecord, assets: bigint, deposit: bigint) => {
    await runRoute({ l1, withdrawalId }, move, { assets, deposit })
    pace.wake()
  }
  return { l1, session, relay, withdrawalId }
}

describe("the holdings commands", () => {
  it("lists the served holding, open to moves in, and reads the account's balances", async () => {
    const { session } = await world()
    expect(await listHoldings(session)).toMatchObject([{ id: SKY, exitOnly: false }])
    expect(await readBalances(session)).toMatchObject({
      main: 1_000n,
      holdings: [{ line: { id: SKY }, shares: 500n }],
    })
    await expect(readBalances(session, "fea-none")).rejects.toMatchObject({
      code: "holding.noRoute",
    })
  })

  it("moves funds in and back out: pending once burned, done and counted once the route ran", async () => {
    const { session, relay } = await world()
    const quote = await session.quote(SKY, "in", 400n).read()
    const move = await startMove(session, "in", SKY, 400n, quote)
    const state = moveState(session, move.id)
    expect(state.get()).toBe("pending")

    await relay(move, quote.routed, quote.expectedOut)
    expect((await settledMove(session, move.id)).phase).toBe("claimed")
    expect(state.get()).toBe("done")
    const shares = 500n + quote.expectedOut
    expect(await readBalances(session, SKY)).toMatchObject({ main: 600n, holdings: [{ shares }] })

    const back = await session.quote(SKY, "out", 200n).read()
    const out = await startMove(session, "out", SKY, 200n, back)
    await relay(out, back.routed, back.expectedOut)
    await settledMove(session, out.id)
    expect(await readBalances(session, SKY)).toMatchObject({
      main: 600n + back.expectedOut,
      holdings: [{ shares: shares - 200n }],
    })
  })

  it("takes no funds into a holding the profile stops listing, and still lets its shares out", async () => {
    const { session, relay } = await world([])
    expect(await listHoldings(session)).toMatchObject([{ id: SKY, exitOnly: true }])
    await expect(startMove(session, "in", SKY, 100n)).rejects.toMatchObject({
      code: "move.exitOnly",
    })
    const back = await session.quote(SKY, "out", 500n).read()
    const out = await startMove(session, "out", SKY, 500n, back)
    await relay(out, back.routed, back.expectedOut)
    await settledMove(session, out.id)
    expect(await readBalances(session, SKY)).toMatchObject({ holdings: [] })
  })

  it("lists a listed Invest asset after Savings, and sells or swaps none of it", async () => {
    const { session } = await world([SKY], undefined, [WETH.id])
    expect(await listHoldings(session)).toMatchObject([
      { id: SKY, exitOnly: false },
      { id: WETH.id, exitOnly: false },
    ])
    expect(listedHoldings(session.served).map((h) => h.id)).toEqual([SKY, WETH.id])
    for (const refused of [
      startMove(session, "out", WETH.id, 1n),
      startVaultSwap(session, SKY, WETH.id, 1n),
      startVaultSwap(session, WETH.id, SKY, 1n),
    ])
      await expect(refused).rejects.toMatchObject({ code: "holding.noRoute" })
    expect(await session.withdrawals.all()).toEqual([])
  })

  it("refuses a swap on Sky's escrow rail and burns nothing", async () => {
    const { session } = await world()
    await expect(startVaultSwap(session, SKY, SKY, 100n)).rejects.toMatchObject({
      code: "move.noVaultSwap",
    })
    expect(await readBalances(session, SKY)).toMatchObject({ holdings: [{ shares: 500n }] })
  })

  it("follows a move whose burn was sent with its outcome unread, until it settles", async () => {
    const { session, relay } = await world([SKY], unsure)
    const quote = await session.quote(SKY, "in", 400n).read()
    const move = await startMove(session, "in", SKY, 400n, quote)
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

  it("lists a move with where it stands, and recovers one whose escrow stalled", async () => {
    const { session, l1, withdrawalId } = await world()
    const move = await startMove(session, "in", SKY, 100n)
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
