// The `holdings` commands' functions on the running sandbox. The cases share one account, in order.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createPace } from "@obsidion/core/cadence"
import type { SkyEscrowHolding } from "@obsidion/core/oxide"
import { savingsHoldings, type MoveDirection, type MoveRecord } from "@obsidion/front-core/headless"
import { MockDaiUsdsAbi } from "@obsidion/l1-contracts/abis/MockDaiUsds.js"
import { SkyWithdrawalExecutorAbi } from "@obsidion/l1-contracts/abis/SkyWithdrawalExecutor.js"
import {
  concat,
  createTestClient,
  erc20Abi,
  http,
  pad,
  parseUnits,
  publicActions,
  type Address,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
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
  recoverMove,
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
if (!found) throw new Error("the sandbox serves no Sky escrow holding")
const holding = found
const SKY = holding.id
const l1 = createTestClient({
  mode: "anvil",
  chain: foundry,
  transport: http(served.l1RpcUrl),
}).extend(publicActions)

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

const dai = (at: Address) =>
  l1.readContract({
    address: holding.base.underlying as Address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [at],
  })

/**
 * Breaks or mends the DAI/USDS converter every escrow's run goes through. The flag is written in
 * place: the converter's owner is the relayer's own L1 key, whose nonce a transaction would race.
 */
async function setBroken(broken: boolean) {
  const address = await l1.readContract({
    address: holding.escrow.withdrawalExecutor as Address,
    abi: SkyWithdrawalExecutorAbi,
    functionName: "DAI_USDS",
  })
  const converter = { address, abi: MockDaiUsdsAbi } as const
  const owner = await l1.readContract({ ...converter, functionName: "owner" })
  // The flag packs into the owner's slot, above the address.
  const value = pad(concat([broken ? "0x01" : "0x00", owner]), { size: 32 })
  await l1.setStorageAt({ address, index: 0, value })
  const [flag, kept] = await Promise.all([
    l1.readContract({ ...converter, functionName: "broken" }),
    l1.readContract({ ...converter, functionName: "owner" }),
  ])
  if (flag !== broken || kept !== owner) throw new Error("the converter keeps its flag elsewhere")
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

/** Resolves once the session saves a move it does not hold yet. */
function nextMove(): Promise<void> {
  const { view } = current().moves
  const held = new Set(view.get().records.map((m) => m.id))
  let off = () => {}
  return new Promise<void>((resolve) => {
    off = view.subscribe(() => {
      if (view.get().records.some((m) => !held.has(m.id))) resolve()
    })
  }).finally(() => off())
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
  // A run that died mid-recovery left the converter broken.
  await setBroken(false)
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

  it("recovers a move whose escrow cannot run, to the address it names", async () => {
    const to = privateKeyToAccount(generatePrivateKey()).address
    // A move is quoted before it is saved, and its quote simulates the escrow's run. So the
    // converter breaks once the move is saved, before its burn is sent: the release then pays the
    // escrow, whose run reverts, and it keeps the DAI.
    const starting = startMove(current(), "in", SKY, AMOUNT)
    try {
      await Promise.race([nextMove(), starting])
      await setBroken(true)
      const move = await starting
      if (move.rail !== "skyEscrow") throw new Error(`${move.id} is not an escrow move`)
      const { address: escrow } = move.escrow
      const ended = settled(move.id).then((record) => {
        if (record.phase === "recovered") return record
        const why = record.phase === "claimed" ? ": its escrow ran before the converter broke" : ""
        throw new Error(`move ${move.id} ended ${record.phase}${why}`, { cause: record.failure })
      })
      // A recovery is refused until the burn's record carries its withdrawal id: a `done` one does.
      const released = vi.waitFor(async () => {
        const burns = await current().withdrawals.all()
        expect(burns.find((b) => b.localId === move.withdrawalLocalId)?.phase).toBe("done")
      }, L1_WAIT)
      await Promise.race([released, ended])
      const held = await dai(escrow)
      expect(held).toBeGreaterThan(0n)
      const txHash = await recoverMove(current(), move.id, to)
      expect(await ended).toMatchObject({
        phase: "recovered",
        recoveredTo: to,
        l1: { recoveryTx: txHash },
      })
      expect(await dai(to)).toBe(held)
      await expect(recoverMove(current(), move.id, to)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
    } finally {
      await setBroken(false)
    }
  })

  it("rebuilds the same moves from the chain on an empty database", async () => {
    const saved = await savedMoves()
    expect(saved.map((m) => m.phase).sort()).toEqual(["claimed", "claimed", "recovered"])
    await close()
    rmSync(accountPaths(stateDir, ALIAS).db)
    await open()
    await vi.waitFor(async () => {
      expect(await savedMoves()).toEqual(saved.map((m) => ({ ...m, replayed: true })))
    }, L1_WAIT)
  })
})
