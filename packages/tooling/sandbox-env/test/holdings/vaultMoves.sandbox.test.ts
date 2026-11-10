// The `holdings` commands' functions on the running sandbox's vault holding, a mock vault on the
// executor rail. The cases share one account, in order.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createPace } from "@obsidion/core/cadence"
import type { ExecutorHolding } from "@obsidion/core/oxide"
import type { MoveDirection, MoveRecord } from "@obsidion/front-core/headless"
import {
  createTestClient,
  http,
  parseAbi,
  parseUnits,
  publicActions,
  walletActions,
  type Address,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  accountPaths,
  createAccount,
  fundAccount,
  openAccount,
} from "../../scripts/holdings/account"
import { listMoves, readBalances, settledMove, startMove } from "../../scripts/holdings/commands"
import { readServed, servedProfileUrl } from "../../scripts/holdings/served"
import { openSession, type HoldingsSession } from "../../scripts/holdings/session"

const ALIAS = "vault-moves"
const AMOUNT = parseUnits("10", 18)
const WAIT_MS = 300_000
const L1_WAIT = { timeout: WAIT_MS, interval: 2_000 }
/** Long enough for the relayer to simulate a paused vault's release and defer it. */
const PAUSED_MS = 45_000
/** Anvil's first dev account: the sandbox deployer, which owns its mock vaults. */
const VAULT_OWNER = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
)

const served = await readServed(servedProfileUrl())
const found = served.holdings.holdings.find((h): h is ExecutorHolding => h.rail === "executor")
if (!found)
  throw new Error("the sandbox serves no vault holding: was it up with OXIDE_SANDBOX_VAULTS=0?")
const holding = found
const VAULT = holding.id
const l1 = createTestClient({
  mode: "anvil",
  chain: foundry,
  account: VAULT_OWNER,
  transport: http(served.l1RpcUrl),
})
  .extend(publicActions)
  .extend(walletActions)

const mockVault = {
  address: holding.held.underlying as Address,
  abi: parseAbi([
    "function pause()",
    "function unpause()",
    "function paused() view returns (bool)",
    "function setLiquidity(uint256)",
    "function setFees(uint256 depositBps, uint256 redeemBps)",
    "function convertToShares(uint256 assets) view returns (uint256)",
    "function convertToAssets(uint256 shares) view returns (uint256)",
  ]),
} as const

async function setPaused(paused: boolean) {
  if ((await l1.readContract({ ...mockVault, functionName: "paused" })) === paused) return
  const hash = await l1.writeContract({ ...mockVault, functionName: paused ? "pause" : "unpause" })
  await l1.waitForTransactionReceipt({ hash })
}

async function setFees(depositBps: bigint, redeemBps: bigint) {
  const hash = await l1.writeContract({
    ...mockVault,
    functionName: "setFees",
    args: [depositBps, redeemBps],
  })
  await l1.waitForTransactionReceipt({ hash })
}

const stateDir = mkdtempSync(join(tmpdir(), "holdings-vault-moves-"))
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
  const { main, holdings } = await readBalances(current(), VAULT)
  return { main, shares: holdings[0]?.shares ?? 0n }
}

/** The move once settled; one still open after the wait fails with where it stands. */
async function settled(id: string, waitMs = WAIT_MS): Promise<MoveRecord> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(async () => {
      const move = await current().moves.get(id)
      reject(new Error(`move ${id} is still ${move?.phase}`))
    }, waitMs)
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
  const quote = await current().quote(VAULT, direction, amount).read()
  const move = await startMove(current(), direction, VAULT, amount, quote)
  const { phase, deposit, quote: quoted } = await settled(move.id)
  expect(phase).toBe("claimed")
  expect(deposit?.amount).toBeGreaterThan(0n)
  return { landed: deposit?.amount ?? 0n, quoted: quoted! }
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
    burn: move.replayedFrom ?? burns.find((b) => b.localId === move.withdrawalLocalId)?.l2TxHash,
    replayed: move.replayedFrom !== undefined,
  }))
  return moves.sort((a, b) => a.nonce.localeCompare(b.nonce))
}

beforeAll(async () => {
  // A run that died mid-case left the vault paused or charging fees.
  await setPaused(false)
  await setFees(0n, 0n)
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
    await setPaused(false)
    await setFees(0n, 0n)
    await close()
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
})

describe("the holdings commands on the sandbox's vault", () => {
  it("moves funds in: the burn leaves Main and the deposit lands as shares", async () => {
    const before = await figures()
    const { landed } = await moved("in", AMOUNT)
    expect(await figures()).toEqual({
      main: before.main - AMOUNT,
      shares: before.shares + landed,
    })
  })

  it("moves every share back out to Main", async () => {
    const before = await figures()
    const { landed } = await moved("out", before.shares)
    expect(await figures()).toEqual({ main: before.main + landed, shares: 0n })
  })

  it("settles a move in and out of a vault that charges fees, each landing at or over its floor", async () => {
    await setFees(100n, 50n)
    try {
      const moveIn = await moved("in", AMOUNT)
      expect(moveIn.landed).toBeGreaterThanOrEqual(moveIn.quoted.minOut)
      const feeFree = (fn: "convertToShares" | "convertToAssets", amount: bigint) =>
        l1.readContract({ ...mockVault, functionName: fn, args: [amount] })
      expect(moveIn.landed).toBeLessThan(await feeFree("convertToShares", moveIn.quoted.routed))

      const moveOut = await moved("out", (await figures()).shares)
      expect(moveOut.landed).toBeGreaterThanOrEqual(moveOut.quoted.minOut)
      expect(moveOut.landed).toBeLessThan(await feeFree("convertToAssets", moveOut.quoted.routed))
    } finally {
      await setFees(0n, 0n)
    }
  })

  it("holds a move whose route reverts while its vault is paused, and settles it once unpaused", async () => {
    // A move is quoted before it is saved, and its quote simulates the route. So the vault pauses
    // once the move is saved, before its burn is sent.
    const starting = startMove(current(), "in", VAULT, AMOUNT)
    try {
      await Promise.race([nextMove(), starting])
      await setPaused(true)
      const move = await starting
      await vi.waitFor(async () => {
        const burns = await current().withdrawals.all()
        expect(burns.find((b) => b.localId === move.withdrawalLocalId)?.phase).toBe("finalizing_l1")
      }, L1_WAIT)
      // The relayer's simulation of the release reverts, and it defers the release: no L1 tx.
      await new Promise((resolve) => setTimeout(resolve, PAUSED_MS))
      const held = await current().moves.get(move.id)
      expect(held?.phase).toBe("burned")
      expect(held?.failure).toBeUndefined()
      await setPaused(false)
      expect(await settled(move.id)).toMatchObject({ phase: "claimed" })
    } finally {
      await setPaused(false)
    }
  })

  it("rebuilds the same moves from the chain on an empty database", async () => {
    const saved = await savedMoves()
    expect(saved.map((m) => m.phase)).toEqual(Array(5).fill("claimed"))
    await close()
    rmSync(accountPaths(stateDir, ALIAS).db)
    await open()
    await vi.waitFor(async () => {
      expect(await savedMoves()).toEqual(saved.map((m) => ({ ...m, replayed: true })))
    }, L1_WAIT)
  })
})
