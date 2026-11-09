import type { Hash, Hex } from "viem"
import type { Database } from "../../../engine/database"
import { WalletError } from "../../../engine/errors"
import { scanRange, scannedTo } from "../../../engine/moveScanCursor"
import type { MoveStore } from "../../../engine/moves"
import type { MoveEvent, MoveRecord } from "../../../engine/moveTransition"
import { task, type Task } from "../../../engine/runtime"
import type { Service } from "../../../engine/service"
import { WITHDRAWAL_SUBMIT_TIMEOUT_MS, type Withdrawals } from "../../../engine/withdrawals"
import type { MovePorts, MoveRoute, MoveRoutes, RouteHolding } from "./types"

export const MOVES_SETTLE_MS = 10_000
const SETTLE_BACKOFF = { baseMs: MOVES_SETTLE_MS, maxMs: 10 * 60_000 }

/** What the moves' tasks and service write and read besides the ports. */
export interface MovesDeps {
  /** The account's database, which holds the move store. */
  db: Database
  moves: MoveStore
  withdrawals: Pick<Withdrawals, "get">
  now: () => number
}

export interface HoldingRoute {
  holding: RouteHolding
  routes: MoveRoutes
  route: MoveRoute
}

/** The holding `holdingId` names, its rail's port, and its route as that port reads it. */
export async function routeOf(ports: MovePorts, holdingId: string): Promise<HoldingRoute> {
  const holding = ports.holdings.find((h) => h.id === holdingId)
  if (!holding) throw new WalletError("holding.noRoute", `no holding ${holdingId}`)
  const routes = ports.routes[holding.rail]
  if (!routes) throw new WalletError("holding.noRoute", `no port for ${holding.rail}`)
  return { holding, routes, route: await routes.read(holding) }
}

/**
 * What L1 shows of a move: its release, read by `withdrawalId` until the move is released, its
 * route's run or recovery, and its deposit, one bounded range a pass. A run and the deposit it makes
 * are searched from the same cursor. `releaseTx`: the release's hash, where the burn's record has
 * it.
 */
export async function chainEvents(
  { routes, route }: Pick<HoldingRoute, "routes" | "route">,
  move: MoveRecord,
  withdrawalId: Hex | undefined,
  head: bigint,
  at: number,
  releaseTx?: Hash,
): Promise<MoveEvent[]> {
  const from = (move.scannedTo ?? move.scanFrom - 1n) + 1n
  const range = scanRange(from, head)
  const to = range && scannedTo(move.scanFrom, range.to, head)
  const scanned: MoveEvent[] = to === undefined ? [] : [{ type: "scanned", to }]
  const released: MoveEvent[] = []
  if (move.phase === "burning" || move.phase === "burned") {
    if (withdrawalId === undefined) return []
    if (!(await routes.released(route, move.direction, withdrawalId))) {
      return [{ type: "observed", limits: await routes.limits(route), at }]
    }
    const outcome = range && (await routes.outcome(route, move, range))
    if (outcome?.kind === "recovered") {
      return [{ type: "recovered", txHash: outcome.txHash, to: outcome.to, at }]
    }
    if (outcome?.kind !== "ran") {
      return [...scanned, { type: "observed", limits: await routes.limits(route), at }]
    }
    released.push({ type: "released", txHash: releaseTx, assets: outcome.assets })
  }
  const found =
    range && (await routes.findDeposit(route, move.direction, move.recipientCommitment, range))
  if (!found) return [...released, ...scanned]
  return [...released, { type: "depositSeen", txHash: found.txHash, deposit: found.deposit }]
}

/** Applies `events` to the move in one transaction, through its transition. */
async function commit(deps: MovesDeps, id: string, events: readonly MoveEvent[]) {
  if (events.length === 0) return undefined
  return deps.db.write(async (w) => {
    let record: MoveRecord | undefined
    for (const event of events) record = (await deps.moves.apply(id, event, w)) ?? record
    return record
  })
}

/** What the burn's record, saved under `localId`, says of a move started at `startTime`. */
async function burnEvents(
  deps: MovesDeps,
  localId: string,
  startTime: number,
  at: number,
): Promise<{ events: MoveEvent[]; withdrawalId?: Hex; releaseTx?: Hash }> {
  const burn = await deps.withdrawals.get(localId)
  if (!burn) {
    // The record is seeded after the move: a move this young may still be proving.
    const stale = at - startTime >= WITHDRAWAL_SUBMIT_TIMEOUT_MS
    return { events: stale ? [{ type: "dropped", at }] : [] }
  }
  if (burn.phase === "failed") {
    // A burn a reorg dropped may yet be seen included.
    if (burn.droppedBurn) return { events: [] }
    const failure = burn.failure ?? { code: "withdrawal.failed" }
    return { events: [{ type: "failed", failure, at }] }
  }
  if (burn.blockNumber === undefined) return { events: [] }
  return {
    events: [{ type: "burnMined" }],
    withdrawalId: burn.withdrawalId,
    releaseTx: burn.l1TxHash,
  }
}

/** Carries one move as far as the chain allows, then claims its deposit once seen. */
async function settleMove(
  deps: MovesDeps,
  ports: MovePorts,
  move: MoveRecord,
  head: (routes: MoveRoutes) => Promise<bigint>,
): Promise<void> {
  const at = deps.now()
  const route = await routeOf(ports, move.holdingId)
  let record: MoveRecord | undefined = move
  if (move.phase !== "depositSeen") {
    const burn =
      move.withdrawalLocalId === undefined
        ? { events: [], withdrawalId: move.withdrawalId }
        : await burnEvents(deps, move.withdrawalLocalId, move.startTime, at)
    const ended = burn.events.some((e) => e.type === "dropped" || e.type === "failed")
    const chain = ended
      ? []
      : await chainEvents(
          route,
          move,
          burn.withdrawalId,
          await head(route.routes),
          at,
          burn.releaseTx,
        )
    record = await commit(deps, move.id, [...burn.events, ...chain])
  }
  if (record?.phase !== "depositSeen" || !record.deposit) return
  const { holding } = route
  const destination = record.direction === "in" ? holding.held : holding.base
  const { recipient } = ports.account.salts(record.nonce, record.rail)
  await ports.account.claim(destination, { ...record.deposit, secret: recipient })
  await deps.moves.apply(record.id, { type: "claimed", at: deps.now() })
}

/**
 * One pass over every open move. Every port reads the same L1, whose head is read once a pass. A move
 * whose read or claim fails leaves the others their pass; the first failure then fails the pass.
 */
export async function settlePass(
  deps: MovesDeps,
  ports: MovePorts,
  signal: AbortSignal,
): Promise<void> {
  await deps.moves.ready
  const open = await deps.moves.open()
  let read: Promise<bigint> | undefined
  const head = (routes: MoveRoutes) => (read ??= routes.head())
  let failure: { error: unknown } | undefined
  for (const move of open) {
    if (signal.aborted) return
    try {
      await settleMove(deps, ports, move, head)
    } catch (error) {
      failure ??= { error }
    }
  }
  if (failure) throw failure.error
}

/** Settles the open moves every 10 s once the first balance is in; a failed pass backs off. */
export function settleMoves(deps: MovesDeps & { ports: Service<MovePorts> }): Task {
  return task("settleMoves", {
    needs: { ports: deps.ports },
    after: { firstBalance: true },
    every: MOVES_SETTLE_MS,
    backoff: SETTLE_BACKOFF,
    run: ({ ports, signal }) => settlePass(deps, ports, signal),
  })
}
