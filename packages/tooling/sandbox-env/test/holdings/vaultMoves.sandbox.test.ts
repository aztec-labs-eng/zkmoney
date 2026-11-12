// The `holdings` commands' functions on the running sandbox's vault holding, a mock vault on the
// executor rail. The cases share one account, in order.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createPace } from "@obsidion/core/cadence"
import type { ExecutorHolding } from "@obsidion/core/oxide"
import {
  RELAYER_MAX_PENDING_AGE_MS,
  type MoveDirection,
  type MoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { isWithdrawalSpent } from "@obsidion/sdk"
import {
  createTestClient,
  http,
  parseAbi,
  parseUnits,
  publicActions,
  walletActions,
  type Address,
  type Hex,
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
import {
  listMoves,
  readBalances,
  recoverMove,
  settledMove,
  startMove,
} from "../../scripts/holdings/commands"
import { readServed, servedProfileUrl } from "../../scripts/holdings/served"
import { openSession, type HoldingsSession } from "../../scripts/holdings/session"

const ALIAS = "vault-moves"
const AMOUNT = parseUnits("10", 18)
const WAIT_MS = 300_000
const L1_WAIT = { timeout: WAIT_MS, interval: 2_000 }
/** Past the relayer's max pending age: the wait after which a stuck move is offered recovery. */
const STUCK_MS = RELAYER_MAX_PENDING_AGE_MS + 60 * 60 * 1000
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

const balanceOf = (token: string, owner: Address) =>
  l1.readContract({
    address: token as Address,
    abi: parseAbi(["function balanceOf(address) view returns (uint256)"]),
    functionName: "balanceOf",
    args: [owner],
  })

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
/** How far the session's clock runs ahead of the wall's: time passing, without a wait. */
let ahead = 0
/** The holdings the profile lists, as the session opens. */
let listed = served.listed
let session: HoldingsSession | undefined
const open = async () =>
  (session = await openSession({ stateDir, served: { ...served, listed } }, ALIAS, {
    now: () => Date.now() + ahead,
    pace: createPace(),
  }))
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

/** Starts a move, pauses the vault once it is saved, and resolves once its burn waits on L1. */
async function heldByPausedVault(direction: MoveDirection, amount: bigint) {
  // A move is quoted before it is saved, and its quote simulates the route. So the vault pauses
  // once the move is saved, before its burn is sent.
  const starting = startMove(current(), direction, VAULT, amount)
  await Promise.race([nextMove(), starting])
  await setPaused(true)
  const move = await starting
  let burn: WithdrawalRecord | undefined
  await vi.waitFor(async () => {
    burn = (await current().withdrawals.all()).find((b) => b.localId === move.withdrawalLocalId)
    expect(burn?.phase).toBe("finalizing_l1")
  }, L1_WAIT)
  const held = await current().moves.get(move.id)
  expect(held?.phase).toBe("burned")
  expect(held?.failure).toBeUndefined()
  return { move, withdrawalId: burn!.withdrawalId as Hex, burnTx: burn!.l2TxHash! }
}

/** A stuck move's recovery to the account's recovery account; resolves to what that received. */
async function recovered(id: string, token: string) {
  const to = current().ports.account.recoveryAccount
  const before = await balanceOf(token, to)
  await recoverMove(current(), id)
  expect(await current().moves.get(id)).toMatchObject({ phase: "recovered", recoveredTo: to })
  return (await balanceOf(token, to)) - before
}

/** Reopens the session on an empty database, as a fresh device opens the same account. */
async function freshDatabase() {
  await close()
  rmSync(accountPaths(stateDir, ALIAS).db)
  await open()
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
    await fundAccount(opened, served.main, 4n * AMOUNT)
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

  it("recovers a move in that its paused vault holds past the relayer's wait, paying the base token on L1", async () => {
    try {
      const { move } = await heldByPausedVault("in", AMOUNT)
      // The relayer may still release it.
      await expect(recoverMove(current(), move.id)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
      ahead = STUCK_MS
      expect(await recovered(move.id, holding.base.token)).toBe(AMOUNT)
    } finally {
      ahead = 0
      await setPaused(false)
    }
  })

  it("refuses the recovery of a move the relayer released first once its vault unpaused, and settles it", async () => {
    try {
      const { move, withdrawalId } = await heldByPausedVault("in", AMOUNT)
      await setPaused(false)
      const portal = holding.base.portal as Hex
      await vi.waitFor(
        async () => expect(await isWithdrawalSpent(l1, portal, withdrawalId)).toBe(true),
        L1_WAIT,
      )
      ahead = STUCK_MS
      await expect(recoverMove(current(), move.id)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
      expect(await settled(move.id)).toMatchObject({ phase: "claimed" })
    } finally {
      ahead = 0
      await setPaused(false)
    }
  })

  it("recovers a move out that its paused vault holds past the relayer's wait, paying the shares on L1", async () => {
    try {
      const shares = (await figures()).shares / 2n
      const { move } = await heldByPausedVault("out", shares)
      ahead = STUCK_MS
      expect(await recovered(move.id, holding.held.token)).toBe(shares)
    } finally {
      ahead = 0
      await setPaused(false)
    }
  })

  it("moves out of a vault the profile no longer lists, and refuses a move in", async () => {
    listed = served.holdings.holdings.map((h) => h.id).filter((id) => id !== VAULT)
    try {
      await close()
      await open()
      await expect(startMove(current(), "in", VAULT, AMOUNT)).rejects.toMatchObject({
        code: "move.exitOnly",
      })
      const before = await figures()
      expect(before.shares).toBeGreaterThan(0n)
      const { landed } = await moved("out", before.shares)
      expect(await figures()).toEqual({ main: before.main + landed, shares: 0n })
    } finally {
      listed = served.listed
      await close()
      await open()
    }
  })

  it("rebuilds the same moves from the chain on an empty database", async () => {
    const saved = await savedMoves()
    const phases = [...Array(6).fill("claimed"), "recovered", "recovered"]
    expect(saved.map((m) => m.phase).sort()).toEqual(phases.sort())
    await freshDatabase()
    await vi.waitFor(async () => {
      expect(await savedMoves()).toEqual(saved.map((m) => ({ ...m, replayed: true })))
    }, L1_WAIT)
  })

  it("rebuilds an unfinished move into a vault the profile no longer lists on an empty database, and recovers it", async () => {
    expect((await figures()).shares).toBe(0n)
    try {
      const { burnTx } = await heldByPausedVault("in", AMOUNT)
      listed = served.holdings.holdings.map((h) => h.id).filter((id) => id !== VAULT)
      await freshDatabase()
      const rebuilt = await vi.waitFor(async () => {
        const move = current()
          .moves.view.get()
          .records.find((m) => m.replayedFrom === burnTx)
        expect(move?.phase).toBe("burned")
        return move!
      }, L1_WAIT)
      // A rebuilt move waits from its burn's block time, which the sandbox's chain runs ahead of.
      ahead = Math.max(STUCK_MS, rebuilt.startTime + STUCK_MS - Date.now())
      expect(await recovered(rebuilt.id, holding.base.token)).toBe(AMOUNT)
    } finally {
      ahead = 0
      listed = served.listed
      await setPaused(false)
    }
  })
})
