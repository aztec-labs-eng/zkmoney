// The `holdings` commands' functions on the running sandbox, for Sky's savings on the executor. The
// cases share one account, in order.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createPace } from "@obsidion/core/cadence"
import type { SkyEscrowHolding } from "@obsidion/core/oxide"
import { savingsHoldings, type MoveDirection, type MoveRecord } from "@obsidion/front-core/headless"
import { parseUnits } from "viem"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  accountPaths,
  createAccount,
  fundAccount,
  openAccount,
} from "../../scripts/holdings/account"
import {
  listMoves,
  moveState,
  readBalances,
  settledMove,
  startMove,
} from "../../scripts/holdings/commands"
import { readServed, servedProfileUrl } from "../../scripts/holdings/served"
import { openSession, type HoldingsSession } from "../../scripts/holdings/session"

const ALIAS = "moves"
const AMOUNT = parseUnits("10", 18)
const WAIT_MS = 300_000
const L1_WAIT = { timeout: WAIT_MS, interval: 2_000 }

const served = await readServed(servedProfileUrl())
const found = savingsHoldings(served.holdings, served.listed).find(
  (h): h is SkyEscrowHolding => h.rail === "skyEscrow",
)
if (!found?.executorView) throw new Error("the sandbox serves no Sky holding on the executor")
const holding = found
const SKY = holding.id
const stateDir = mkdtempSync(join(tmpdir(), "holdings-moves-"))
const env = { stateDir, served }
let session: HoldingsSession | undefined
const open = async () =>
  (session = await openSession(env, ALIAS, { now: Date.now, pace: createPace() }))
const current = () => {
  if (!session) throw new Error("the session did not open")
  return session
}
const close = async () => {
  const closing = session
  session = undefined
  await closing?.close()
}

const figures = async () => {
  const { main, holdings } = await readBalances(current(), SKY)
  return { main, shares: holdings[0]?.shares ?? 0n }
}

/** The move once settled; one still open after the wait fails with where it stands. */
async function settled(id: string): Promise<MoveRecord> {
  const state = moveState(current(), id)
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`move ${id} is still ${state.get()}`)), WAIT_MS)
  })
  return Promise.race([settledMove(current(), id), late]).finally(() => clearTimeout(timer))
}

/** Quotes, starts and settles a move as `holdings in` and `out` do; resolves to what landed. */
async function moved(direction: MoveDirection, amount: bigint) {
  const quote = await current().quote(SKY, direction, amount).read()
  const move = await startMove(current(), direction, SKY, amount, quote)
  const { phase, deposit } = await settled(move.id)
  expect(phase).toBe("claimed")
  expect(deposit?.amount).toBeGreaterThan(0n)
  return deposit?.amount ?? 0n
}

/** The saved moves with each one's burn, in an order no database decides. */
async function savedMoves() {
  const burns = await current().withdrawals.all()
  const moves = (await listMoves(current())).map(({ move }) => ({
    nonce: move.nonce,
    direction: move.direction,
    amount: move.amount,
    phase: move.phase,
    landed: move.deposit?.amount,
    recoveredTo: move.recoveredTo,
    burn: move.replayedFrom ?? burns.find((b) => b.localId === move.withdrawalLocalId)?.l2TxHash,
    replayed: move.replayedFrom !== undefined,
  }))
  return moves.sort((a, b) => a.nonce.localeCompare(b.nonce))
}

beforeAll(async () => {
  await createAccount(env, ALIAS)
  const opened = await openAccount(env, ALIAS)
  try {
    await fundAccount(opened, served.main, 3n * AMOUNT)
  } finally {
    await opened.close()
  }
  await open()
})

afterAll(async () => {
  try {
    await close()
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
})

describe("the holdings commands on the sandbox", () => {
  it("moves funds in: the burn leaves Main and the deposit lands as shares", async () => {
    const before = await figures()
    const landed = await moved("in", AMOUNT)
    expect(await figures()).toEqual({
      main: before.main - AMOUNT,
      shares: before.shares + landed,
    })
  })

  it("moves every share back out to Main", async () => {
    const before = await figures()
    const landed = await moved("out", before.shares)
    expect(await figures()).toEqual({ main: before.main + landed, shares: 0n })
  })

  it("rebuilds the same moves from the chain on an empty database", async () => {
    const saved = await savedMoves()
    expect(saved.map((m) => m.phase).sort()).toEqual(["claimed", "claimed"])
    await close()
    rmSync(accountPaths(stateDir, ALIAS).db)
    await open()
    await vi.waitFor(async () => {
      expect(await savedMoves()).toEqual(saved.map((m) => ({ ...m, replayed: true })))
    }, L1_WAIT)
  })
})
