import type { Hex } from "viem"
import type { Database } from "../../../engine/store/database"
import { bestEffort, WalletError } from "../../../engine/errors"
import { moveScanRange, scannedTo } from "../../../engine/moves/moveScanCursor"
import type { MoveStore } from "../../../engine/moves/moves"
import {
  sameLog,
  type MoveEvent,
  type MoveQuote,
  type MoveRail,
  type MoveRecord,
} from "../../../engine/moves/moveTransition"
import { task, type Task } from "../../../engine/runtime/runtime"
import type { Service } from "../../../engine/runtime/service"
import {
  WITHDRAWAL_SUBMIT_TIMEOUT_MS,
  type Withdrawals,
} from "../../../engine/withdrawals/withdrawals"
import type {
  MovePorts,
  MoveRoute,
  MoveRoutes,
  MovesAccount,
  RailFields,
  RailMove,
  RailPorts,
  RouteHolding,
  VaultSwapRoutes,
} from "./types"

export const MOVES_SETTLE_MS = 10_000
const MOVES_SETTLE_HIDDEN_MS = 30_000
const SETTLE_BACKOFF = { baseMs: MOVES_SETTLE_MS, maxMs: 10 * 60_000 }

export interface MovesDeps {
  db: Database
  moves: MoveStore
  withdrawals: Pick<Withdrawals, "get">
  now: () => number
  activeSince: () => number
}

export interface SettleDeps extends MovesDeps {
  refreshBalance: () => Promise<void>
}

export interface HoldingRoute<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote> {
  holding: H
  routes: MoveRoutes<H, R, Q>
  route: R
  into?: { holding: H; route: R; vaultSwaps: VaultSwapRoutes<H, R, Q> }
}

export async function withInto<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  at: HoldingRoute<H, R, Q>,
  move: Pick<MoveRecord, "id" | "intoHoldingId">,
  holdings: readonly H[],
  read: (holding: H) => Promise<R>,
): Promise<HoldingRoute<H, R, Q>> {
  if (move.intoHoldingId === undefined) return at
  const holding = holdings.find((h) => h.id === move.intoHoldingId)
  const vaultSwaps = at.routes.vaultSwap
  if (!holding || !vaultSwaps) return at
  return { ...at, into: { holding, route: await read(holding), vaultSwaps } }
}

export function onRail<Rail extends MoveRail>(
  move: MoveRecord,
  rail: Rail,
): move is MoveRecord & RailMove<Rail> {
  return move.rail === rail
}

export async function chainEvents<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  { routes, route, into }: Pick<HoldingRoute<H, R, Q>, "routes" | "route" | "into">,
  move: MoveRecord,
  rail: RailFields<H["rail"]>,
  withdrawalId: Hex | undefined,
  head: bigint,
  at: number,
  signal: AbortSignal,
): Promise<MoveEvent[]> {
  const range = moveScanRange(move, head)
  if (withdrawalId === undefined || !range) return []
  const { releasedIn } = move
  if (!releasedIn && !(await routes.withdrawalSpent(route, move.direction, withdrawalId))) return []
  const to = scannedTo(move.scanFrom, range.to, head)
  const scanned: MoveEvent[] = to === undefined ? [] : [{ type: "scanned", to }]
  signal.throwIfAborted()
  const settled = releasedIn !== undefined && releasedIn.blockNumber < range.from
  const found = settled
    ? undefined
    : await routes.release(route, move.direction, withdrawalId, range)
  const release = settled ? releasedIn : found
  if (!release) return releasedIn ? [] : scanned
  const anew = found && !(releasedIn && sameLog(releasedIn, found))
  const seen: MoveEvent[] = anew ? [{ type: "releaseSeen", ...found }] : []
  const funds = { ...rail, recipientCommitment: move.recipientCommitment, withdrawalId, release }
  const outcome = into
    ? await into.vaultSwaps.outcome(route, into.route, funds, range, signal)
    : await routes.outcome(route, { ...funds, direction: move.direction }, range, signal)
  if (outcome?.kind === "recovered") {
    return [...seen, { type: "recovered", txHash: outcome.txHash, to: outcome.to, at }]
  }
  if (move.intoHoldingId !== undefined && !into) return seen
  if (outcome?.kind !== "ran") return [...seen, ...scanned]
  const { deposit } = outcome
  return [
    ...seen,
    { type: "released", txHash: release.txHash, assets: outcome.assets },
    { type: "depositSeen", txHash: deposit.txHash, deposit: deposit.deposit },
  ]
}

async function commit(deps: MovesDeps, id: string, events: readonly MoveEvent[]) {
  if (events.length === 0) return undefined
  return deps.db.write(async (w) => {
    let record: MoveRecord | undefined
    for (const event of events) record = (await deps.moves.apply(id, event, w)) ?? record
    return record
  })
}

async function burnEvents(
  deps: MovesDeps,
  localId: string,
  startTime: number,
  at: number,
): Promise<{ events: MoveEvent[]; withdrawalId?: Hex }> {
  const burn = await deps.withdrawals.get(localId)
  if (!burn) {
    const earlier = startTime <= deps.activeSince()
    const stale = earlier && at - startTime >= WITHDRAWAL_SUBMIT_TIMEOUT_MS
    return { events: stale ? [{ type: "dropped", at }] : [] }
  }
  if (burn.phase === "failed") {
    if (burn.droppedBurn) return { events: [] }
    const failure = burn.failure ?? { code: "withdrawal.failed" }
    return { events: [{ type: "failed", failure, at }] }
  }
  if (burn.blockNumber === undefined) return { events: [] }
  return { events: [{ type: "burnMined" }], withdrawalId: burn.withdrawalId }
}

async function readMove<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: MovesDeps,
  at: HoldingRoute<H, R, Q>,
  move: MoveRecord & RailMove<H["rail"]>,
  head: Promise<bigint>,
  signal: AbortSignal,
): Promise<(MoveRecord & RailMove<H["rail"]>) | undefined> {
  const now = deps.now()
  const burn =
    move.withdrawalLocalId === undefined
      ? { events: [], withdrawalId: move.withdrawalId }
      : await burnEvents(deps, move.withdrawalLocalId, move.startTime, now)
  const ended = burn.events.some((e) => e.type === "dropped" || e.type === "failed")
  const chain = ended
    ? []
    : await chainEvents(at, move, move, burn.withdrawalId, await head, now, signal)
  const saved = await commit(deps, move.id, [...burn.events, ...chain])
  return saved && onRail(saved, at.routes.rail) ? saved : undefined
}

export async function moveAtHead<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: MovesDeps,
  at: HoldingRoute<H, R, Q>,
  move: MoveRecord & RailMove<H["rail"]>,
  head: bigint,
  signal: AbortSignal,
): Promise<MoveRecord & RailMove<H["rail"]>> {
  let current = move
  while (current.phase === "burning" || current.phase === "burned") {
    const range = moveScanRange(current, head)
    const held =
      (await readMove(deps, at, current, Promise.resolve(head), signal)) ??
      (await deps.moves.get(move.id))
    const next = held && onRail(held, at.routes.rail) ? held : current
    const searched = !range || range.to >= head
    if (searched || (next.phase === current.phase && next.scannedTo === current.scannedTo))
      return next
    current = next
  }
  return current
}

async function settleMove<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: SettleDeps,
  account: MovesAccount,
  at: HoldingRoute<H, R, Q>,
  move: MoveRecord & RailMove<H["rail"]>,
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<void> {
  if (move.rebind) return
  const record =
    move.phase === "depositSeen" ? move : await readMove(deps, at, move, head(), signal)
  if (record?.phase !== "depositSeen" || !record.deposit) return
  const { messageKey } = record.deposit
  if (messageKey && !(await account.messageReady(messageKey))) return
  const lands = at.into?.holding ?? (record.direction === "in" ? at.holding : undefined)
  const destination = lands ? lands.held : at.holding.base
  const { recipient } = account.salts(record.nonce, record.rail)
  await account.claim(destination, { ...record.deposit, secret: recipient }, signal)
  await deps.moves.apply(record.id, { type: "claimed", at: deps.now() })
  await bestEffort("balance.unread", deps.refreshBalance())
}

async function settleHolding<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: SettleDeps,
  account: MovesAccount,
  { routes, holding }: Pick<HoldingRoute<H, R, Q>, "routes" | "holding">,
  rail: { holdings: readonly H[]; read: (holding: H) => Promise<R> },
  moves: readonly (MoveRecord & RailMove<H["rail"]>)[],
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<void> {
  const at = { holding, routes, route: await rail.read(holding) }
  if (moves.some((move) => move.phase !== "depositSeen")) await head()
  const settle = async (move: MoveRecord & RailMove<H["rail"]>) =>
    settleMove(
      deps,
      account,
      await withInto(at, move, rail.holdings, rail.read),
      move,
      head,
      signal,
    )
  for (const move of moves) {
    signal.throwIfAborted()
    await bestEffort("unknown", settle(move))
  }
  signal.throwIfAborted()
}

async function settleRail<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: SettleDeps,
  account: MovesAccount,
  rail: RailPorts<H, R, Q>,
  open: readonly MoveRecord[],
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<{ served: number; failures: unknown[] }> {
  const { routes } = rail
  const holdings = rail.holdings
  const reads = new Map<string, Promise<R>>()
  const read = (holding: H) => {
    const cached = reads.get(holding.id) ?? routes.read(holding)
    reads.set(holding.id, cached)
    return cached
  }
  const result = { served: 0, failures: [] as unknown[] }
  for (const holding of holdings) {
    const moves = open.filter(
      (move): move is MoveRecord & RailMove<H["rail"]> =>
        move.holdingId === holding.id && onRail(move, routes.rail),
    )
    result.served += moves.length
    if (moves.length === 0 || signal.aborted) continue
    try {
      const served = { holdings, read }
      await settleHolding(deps, account, { routes, holding }, served, moves, head, signal)
    } catch (error) {
      result.failures.push(error)
    }
  }
  return result
}

export async function settlePass(
  deps: SettleDeps,
  ports: MovePorts,
  signal: AbortSignal,
): Promise<void> {
  await deps.moves.ready
  const open = await deps.moves.open()
  let read: Promise<bigint> | undefined
  const failures: unknown[] = []
  let served = 0
  for (const bound of ports.rails.get()) {
    const head = () => (read ??= bound(({ routes }) => routes.head()))
    const rail = await bound((r) => settleRail(deps, ports.account, r, open, head, signal))
    served += rail.served
    failures.push(...rail.failures)
  }
  if (failures.length > 0) throw failures[0]
  if (served < open.length) {
    throw new WalletError("holding.noRoute", `${open.length - served} open moves have no port`)
  }
}

export function settleMoves(deps: SettleDeps & { ports: Service<MovePorts> }): Task {
  return task("settleMoves", {
    needs: { ports: deps.ports },
    after: { firstBalance: true },
    every: MOVES_SETTLE_MS,
    whenHidden: MOVES_SETTLE_HIDDEN_MS,
    backoff: SETTLE_BACKOFF,
    run: ({ ports, signal }) => settlePass(deps, ports, signal),
  })
}
