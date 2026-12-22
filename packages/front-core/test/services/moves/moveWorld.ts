// One account's moves over one fake L1: the real stores on a memory database, the executor's port,
// the fake account, and the service and passes built over them. A second device shares the L1 and the account's burns.
import type { Holding } from "@obsidion/core/oxide"
import type { Address } from "viem"
import { vi } from "vitest"
import { executorRoutes } from "../../../src/core/services/moves/executorRoutes"
import { openMoves } from "../../../src/core/services/moves/openMoves"
import { replayPass } from "../../../src/core/services/moves/replayMoves"
import { settlePass, type MovesDeps } from "../../../src/core/services/moves/settleMoves"
import {
  bindRail,
  type BoundRail,
  type MovePorts,
  type MovesAccount,
} from "../../../src/core/services/moves/types"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { createMoveStore } from "../../../src/engine/moves/moves"
import type { MoveRecord } from "../../../src/engine/moves/moveTransition"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  DAI_PORTAL,
  FEED,
  fakeAccount,
  fakeL1,
  frontAccount,
  VAULT_HOLDING,
  type FakeL1,
} from "./fixtures"
import { sides } from "./moveRoutesContract"

type Routes = ReturnType<typeof executorRoutes>

export const L1_START = { number: 7n, timeMs: 1_700_000_000_000 }
/** What a test's move burns: enough of either token to cover the relayer's tip. */
export const MOVE_AMOUNT = 1_000n * 10n ** 18n

export interface WorldOptions {
  l1?: FakeL1
  /** The account's L2 side, shared by a second device. */
  account?: MovesAccount
  /** What the account holds, by portal; the DAI of ten moves by default. */
  balances?: Record<Address, bigint>
  burns?: "sent" | "refused" | "failed" | "inFlight"
  /** Wraps the executor's port, to count or hide its reads. */
  routes?: (routes: Routes) => Routes
  /** The holdings the wallet lists; every holding served by default. */
  listed?: readonly string[]
  /** Binds no rail until `bind()`, as a wallet does for a rail it learns to bind later. */
  unbound?: boolean
  /** The holdings the executor serves; `VAULT_HOLDING` by default. */
  holdings?: readonly Holding[]
  /** The device's storage, as an earlier build left it; empty by default. */
  backend?: MemoryBackend
  /**
   * A background proof the page's prover runs first: each burn waits for it before it seeds its
   * record, as a user flow waits its turn.
   */
  held?: Promise<unknown>
}

export async function moveWorld(opts: WorldOptions = {}) {
  const l1 = opts.l1 ?? fakeL1(L1_START)
  const clock = { now: L1_START.timeMs }
  const now = () => clock.now
  /** When this tab became the wallet's active one. */
  const tab = { activeSince: L1_START.timeMs }
  const db = openDatabase(opts.backend ?? memoryBackend())
  const moves = createMoveStore(db)
  const withdrawals = createWithdrawals({ db, now })
  const account =
    opts.account ?? fakeAccount(l1, opts.balances ?? { [DAI_PORTAL]: 10n * MOVE_AMOUNT }, now)
  const holdings = opts.holdings ?? [VAULT_HOLDING]
  // The fake account claims only the deposits whose commitment the fake L1 stubbed.
  const routes: Routes = {
    ...executorRoutes({ l1: l1.client, eth: { feed: FEED } }),
    commitment: async (secret, recipient) => l1.commitment(secret, recipient),
  }
  const bound = [
    bindRail({
      routes: opts.routes ? opts.routes(routes) : routes,
      holdings,
      listed: new Set(opts.listed ?? holdings.map((h) => h.id)),
    }),
  ]
  const rails = memoryStore<readonly BoundRail[]>(opts.unbound ? [] : bound)
  const front = frontAccount(account, withdrawals, now, opts.burns)
  const { held } = opts
  const ports: MovePorts = {
    rails: rails.readonly,
    account: held ? { ...front, burn: async (r, s) => (await held, front.burn(r, s)) } : front,
  }
  const deps = {
    db,
    moves,
    withdrawals,
    now,
    activeSince: () => tab.activeSince,
  } satisfies MovesDeps
  const service = await openMoves({ ...deps, ports: fixed("ports", ports) }).ready()
  const signal = new AbortController().signal
  const read = async (id: string): Promise<MoveRecord> => {
    const record = await moves.get(id)
    if (!record) throw new Error(`no move ${id}`)
    return record
  }
  return {
    l1,
    clock,
    tab,
    db,
    moves,
    withdrawals,
    account,
    ports,
    deps,
    service,
    read,
    settle: () => settlePass({ ...deps, refreshBalance: async () => undefined }, ports, signal),
    replay: () => replayPass(deps, ports, signal),
    bind: () => rails.set(bound),
    /** The move's withdrawal id, as its burn's record holds it. */
    withdrawalId: async (move: MoveRecord) =>
      move.withdrawalId ?? (await withdrawals.get(move.withdrawalLocalId ?? ""))?.withdrawalId,
  }
}

export type MoveWorld = Awaited<ReturnType<typeof moveWorld>>

/**
 * A move into a vault this tab confirmed a minute after it took over, whose burn waits behind a
 * background proof until `free` runs. `adding` is the confirm's flow.
 */
export async function heldMove() {
  let free!: () => void
  const world = await moveWorld({
    balances: { [DAI_PORTAL]: MOVE_AMOUNT },
    held: new Promise<void>((done) => (free = done)),
  })
  world.clock.now += 60_000
  const adding = world.service.add(VAULT_HOLDING.id, MOVE_AMOUNT, "op-1")
  const move = await vi.waitFor(async () => {
    const [saved] = await world.moves.open()
    if (!saved) throw new Error("the move is not saved yet")
    return saved
  })
  return { world, move, adding, free }
}

/**
 * Ends `move` as an older build did: dropped while its burn waited past the drop time, or failed
 * with its burn on a node's dropped answer.
 */
export async function endAsOlderBuild(
  world: MoveWorld,
  move: MoveRecord,
  ended: "failed" | "dropped",
) {
  const at = world.clock.now
  if (ended === "dropped") return void (await world.moves.apply(move.id, { type: "dropped", at }))
  const failure = { code: "withdrawal.dropped" as const }
  const fields = { phase: "failed" as const, failure }
  await world.withdrawals.apply(move.withdrawalLocalId ?? "", { type: "patch", fields })
  await world.moves.apply(move.id, { type: "failed", failure, at })
}

/**
 * What a relayer does for a vault move: one tx that releases the withdrawal, runs the route and
 * ends in the destination portal's deposit of `deposit` for the vault's `assets`. `ahead`,
 * `forged` and `behind`: a stranger submits the release in a tx of their own, as
 * `FakeL1.executorRun` says.
 */
export async function runVaultRoute(
  world: Pick<MoveWorld, "l1" | "withdrawalId">,
  move: MoveRecord,
  {
    assets,
    deposit,
    ahead,
    forged,
    behind,
  }: { assets: bigint; deposit: bigint; ahead?: bigint; forged?: Address; behind?: bigint },
) {
  const { source } = sides(VAULT_HOLDING, move.direction)
  const withdrawalId = await world.withdrawalId(move)
  if (!withdrawalId) throw new Error(`move ${move.id} has no withdrawal id`)
  return world.l1.executorRun(move.direction, move.recipientCommitment, {
    assets: [assets],
    deposited: deposit,
    release: { portal: source.portal as Address, withdrawalId },
    ahead,
    forged,
    behind,
  })
}
