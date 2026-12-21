// One account's moves over one fake L1: the real stores on a memory database, the fake ports, and
// the service and passes built over them. A second device shares the L1 and the account's burns.
import type { ExecutorHolding } from "@obsidion/core/oxide"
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
  type MoveRoutes,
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
  fakeEscrowRoutes,
  fakeL1,
  frontAccount,
  SKY_HOLDING,
  SKY_VIEW,
  VAULT_HOLDING,
  type FakeEscrowHolding,
  type FakeEscrowQuote,
  type FakeEscrowRoute,
  type FakeL1,
} from "./fixtures"
import { sides } from "./moveRoutesContract"
import { SPOT_HOLDING, spotRoutesOver } from "./spotFixtures"

type EscrowRoutes = MoveRoutes<FakeEscrowHolding, FakeEscrowRoute, FakeEscrowQuote>

export const L1_START = { number: 7n, timeMs: 1_700_000_000_000 }

export interface WorldOptions {
  l1?: FakeL1
  /** The account's L2 side, shared by a second device. */
  account?: MovesAccount
  /** What the account holds, by portal; 1,000 DAI base units by default. */
  balances?: Record<Address, bigint>
  burns?: "sent" | "refused" | "failed" | "inFlight"
  /** Wraps the escrow port, to count or hide its reads. */
  routes?: (routes: EscrowRoutes) => EscrowRoutes
  /** The holdings the wallet lists; the rail's holding by default. */
  listed?: readonly string[]
  /**
   * The rail the world moves on: Sky's escrows by default, or a vault's multi-step executor. `both`
   * binds the two, the executor swapping Sky's holding as `SKY_VIEW`.
   */
  rail?: "skyEscrow" | "executor" | "both"
  /** Binds no rail until `bind()`, as a wallet does for a rail it learns to bind later. */
  unbound?: boolean
  /** The executor rail's holdings; `VAULT_HOLDING` by default. */
  vaults?: readonly ExecutorHolding[]
  /** Binds the executor rail once more, for `SPOT_HOLDING`'s trades. */
  spot?: boolean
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
  const account = opts.account ?? fakeAccount(l1, opts.balances ?? { [DAI_PORTAL]: 1_000n }, now)
  const escrow = fakeEscrowRoutes(l1)
  const routes = opts.routes ? opts.routes(escrow) : escrow
  const vaults = opts.vaults ?? [VAULT_HOLDING]
  const both = opts.rail === "both"
  const listedIds = (ids: string[]) => new Set(opts.listed ?? ids)
  const executorRail = bindRail({
    // The fake account claims only the deposits whose commitment the fake L1 stubbed.
    routes: {
      ...executorRoutes({ l1: l1.client, eth: { feed: FEED } }),
      commitment: async (secret, recipient) => l1.commitment(secret, recipient),
    },
    holdings: vaults,
    ...(both ? { vaultSwapOnly: [SKY_VIEW] } : {}),
    listed: listedIds([...(both ? [SKY_HOLDING.id] : []), ...vaults.map((h) => h.id)]),
  })
  const escrowRail = bindRail({
    routes,
    holdings: [SKY_HOLDING],
    listed: listedIds([SKY_HOLDING.id, ...(both ? vaults.map((h) => h.id) : [])]),
  })
  const savings =
    opts.rail === "executor" ? [executorRail] : both ? [escrowRail, executorRail] : [escrowRail]
  const spotRail = bindRail({
    routes: spotRoutesOver(l1),
    holdings: [SPOT_HOLDING],
    listed: listedIds([SPOT_HOLDING.id]),
  })
  const bound = opts.spot ? [...savings, spotRail] : savings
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
 * A move into Savings this tab confirmed a minute after it took over, whose burn waits behind a
 * background proof until `free` runs. `adding` is the confirm's flow.
 */
export async function heldMove() {
  let free!: () => void
  const world = await moveWorld({ held: new Promise<void>((done) => (free = done)) })
  world.clock.now += 60_000
  const adding = world.service.add(SKY_HOLDING.id, 100n, "op-1")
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

/** `move`'s release, which pays its escrow `funds`: what a run or recovery then takes. */
export async function releaseMove(
  world: Pick<MoveWorld, "l1" | "withdrawalId">,
  move: MoveRecord,
  funds = 97n,
) {
  if (move.rail !== "skyEscrow") throw new Error("the fake releases escrow moves only")
  const withdrawalId = await world.withdrawalId(move)
  if (!withdrawalId) throw new Error(`move ${move.id} has no withdrawal id`)
  const { source } = sides(SKY_HOLDING, move.direction)
  const released = await world.l1.release(source.portal as Address, withdrawalId)
  await world.l1.fund(move.escrow.address, funds)
  return released
}

/**
 * Anyone runs `move`'s escrow on what they paid it, which deposits `amount` to the move's
 * commitment on its destination portal.
 */
export async function strangerRun(world: Pick<MoveWorld, "l1">, move: MoveRecord, amount: bigint) {
  if (move.rail !== "skyEscrow") throw new Error("the fake runs escrows only")
  const { escrow, recipientCommitment } = move
  const portal = sides(SKY_HOLDING, move.direction).destination.portal as Address
  return world.l1.run(
    { rail: "skyEscrow", escrow, target: escrow.address, withdrawal: {}, releaseTip: 0n },
    amount,
    { portal, recipientCommitment },
  )
}

/**
 * What a relayer does for a move whose release spends `withdrawalId`: the release, unless it was
 * made, then, `gap` blocks later, the escrow's run, which deposits `deposit` into the destination
 * portal in its tx for `assets`.
 */
export async function runRoute(
  world: Pick<MoveWorld, "l1" | "withdrawalId">,
  move: MoveRecord,
  { assets, deposit, gap = 0 }: { assets: bigint; deposit: bigint; gap?: number },
) {
  if (move.rail !== "skyEscrow") throw new Error("the fake runs escrows only")
  const { source, destination } = sides(SKY_HOLDING, move.direction)
  const withdrawalId = await world.withdrawalId(move)
  if (!withdrawalId) throw new Error(`move ${move.id} has no withdrawal id`)
  if (!world.l1.spentOn(source.portal as Address, withdrawalId))
    await world.l1.release(source.portal as Address, withdrawalId)
  for (let i = 0; i < gap; i++) await world.l1.mine()
  const { escrow, recipientCommitment } = move
  const ran = await world.l1.run(
    { rail: "skyEscrow", escrow, target: escrow.address, withdrawal: {}, releaseTip: 0n },
    assets,
    { portal: destination.portal as Address, recipientCommitment, amount: deposit },
  )
  const { txHash, blockNumber } = ran
  return { ran, made: { txHash, blockNumber, deposit: ran.deposit } }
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
  if (move.rail !== "executor") throw new Error("not a vault move")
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
