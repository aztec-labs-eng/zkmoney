import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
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
import {
  railHoldings,
  type MovePorts,
  type MoveRoute,
  type MoveRoutes,
  type MovesAccount,
  type RailFields,
  type RailMove,
  type RailPorts,
  type RouteHolding,
  type VaultSwapRoutes,
} from "./types"

export const MOVES_SETTLE_MS = 10_000
const MOVES_SETTLE_HIDDEN_MS = 30_000
const SETTLE_BACKOFF = { baseMs: MOVES_SETTLE_MS, maxMs: 10 * 60_000 }

/** What the moves' tasks and service write and read besides the ports. */
export interface MovesDeps {
  /** The account's database, which holds the move store. */
  db: Database
  moves: MoveStore
  withdrawals: Pick<Withdrawals, "get">
  now: () => number
  /** When this tab became the wallet's active one: it started no move before then. */
  activeSince: () => number
}

/** What settling needs besides the moves' own deps. */
export interface SettleDeps extends MovesDeps {
  /** Reads the account's balances again: once a claim is recorded, so its funds count once. */
  refreshBalance: () => Promise<void>
}

/**
 * A holding with its rail's port and its route as that port reads it, in the port's types. `into`:
 * a swap's destination holding, its route, and the port's swap.
 */
export interface HoldingRoute<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote> {
  holding: H
  routes: MoveRoutes<H, R, Q>
  route: R
  into?: { holding: H; route: R; vaultSwaps: VaultSwapRoutes<H, R, Q> }
}

/**
 * `at` with `move`'s destination, when `move` is a swap: one of `holdings`, its route read by
 * `read`. A destination the rail no longer serves leaves `into` unset: only the swap's recovery,
 * which pays the source's shares, can then be read.
 */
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

/** Whether `move` runs on `rail`, which the port serving its holding names. */
export function onRail<Rail extends MoveRail>(
  move: MoveRecord,
  rail: Rail,
): move is MoveRecord & RailMove<Rail> {
  return move.rail === rail
}

/**
 * What L1 shows of a move whose burn's withdrawal is spent, one bounded range a pass: the release,
 * read by `withdrawalId`, the route's run or recovery after it, and the deposit that run made.
 * Anyone can run a route's L1 target or deposit to the move's commitment, so only the release,
 * which the burn alone makes, anchors the move: while the search has not reached it, nothing it
 * finds is the move's. `rail`: the move's rail fields, in the port's types. `signal` aborts the
 * range's reads.
 */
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
  // An unspent withdrawal leaves the cursor where it is: nothing on L1 is the move's yet.
  if (!releasedIn && !(await routes.withdrawalSpent(route, move.direction, withdrawalId))) return []
  const to = scannedTo(move.scanFrom, range.to, head)
  const scanned: MoveEvent[] = to === undefined ? [] : [{ type: "scanned", to }]
  signal.throwIfAborted()
  // A reorg can move a release the range still covers: it is read again until the cursor passes it.
  const settled = releasedIn !== undefined && releasedIn.blockNumber < range.from
  const found = settled
    ? undefined
    : await routes.release(route, move.direction, withdrawalId, range)
  const release = settled ? releasedIn : found
  // A release a reorg dropped holds the cursor until L1 shows it again.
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
  // Its destination unserved, a swap's run cannot be read: the cursor waits for it.
  if (move.intoHoldingId !== undefined && !into) return seen
  if (outcome?.kind !== "ran") return [...seen, ...scanned]
  const { deposit } = outcome
  return [
    ...seen,
    { type: "released", txHash: release.txHash, assets: outcome.assets },
    { type: "depositSeen", txHash: deposit.txHash, deposit: deposit.deposit },
  ]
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
): Promise<{ events: MoveEvent[]; withdrawalId?: Hex }> {
  const burn = await deps.withdrawals.get(localId)
  if (!burn) {
    // The record is seeded after the move, once the burn's turn on the prover comes. This tab
    // seeds it, or drops the move, itself; one an earlier tab saved can no longer be sent.
    const earlier = startTime <= deps.activeSince()
    const stale = earlier && at - startTime >= WITHDRAWAL_SUBMIT_TIMEOUT_MS
    return { events: stale ? [{ type: "dropped", at }] : [] }
  }
  if (burn.phase === "failed") {
    // A burn a reorg dropped may yet be seen included.
    if (burn.droppedBurn) return { events: [] }
    const failure = burn.failure ?? { code: "withdrawal.failed" }
    return { events: [{ type: "failed", failure, at }] }
  }
  if (burn.blockNumber === undefined) return { events: [] }
  return { events: [{ type: "burnMined" }], withdrawalId: burn.withdrawalId }
}

/**
 * Saves what the burn's record and one bounded read of L1 show of `move`. The move as it is then,
 * or undefined when the read changed nothing.
 */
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

/**
 * `move` as L1 shows it up to `head`: read a bounded range at a time until its route has run, it has
 * ended, or the search is at the head. A command that acts on a move not yet released reads it so
 * first, since a settle pass searches only one range. `signal` aborts the reads.
 */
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
    // A read that changed nothing may have read a copy a settle pass has since moved on.
    const held =
      (await readMove(deps, at, current, Promise.resolve(head), signal)) ??
      (await deps.moves.get(move.id))
    const next = held && onRail(held, at.routes.rail) ? held : current
    const searched = !range || range.to >= head
    // An unspent release leaves the cursor where it was: the route cannot have run.
    if (searched || (next.phase === current.phase && next.scannedTo === current.scannedTo))
      return next
    current = next
  }
  return current
}

/**
 * The account a move's deposit opens to under `secret`: the session's, or the one-key account a
 * backup passkey add moved the wallet from, to which a move burned before the switch commits. A
 * deposit that opens to neither is claimed for the session's.
 */
async function claimant(
  routes: Pick<MoveRoutes, "commitment">,
  account: MovesAccount,
  secret: Fr,
  commitment: Hex,
): Promise<AztecAddress> {
  const opens = async (recipient: AztecAddress) =>
    (await routes.commitment(secret, recipient)).toLowerCase() === commitment.toLowerCase()
  if (await opens(account.address)) return account.address
  const previous = await account.previousAccount()
  return previous && (await opens(previous)) ? previous : account.address
}

/**
 * Carries one move as far as the chain allows, then claims its deposit once its message is on L2,
 * for the account it opens to. Until then the move stays `depositSeen` for a later pass.
 */
async function settleMove<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: SettleDeps,
  account: MovesAccount,
  at: HoldingRoute<H, R, Q>,
  move: MoveRecord & RailMove<H["rail"]>,
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<void> {
  // A deposit an older build bound to no release is claimed once the move's rebind reads it again.
  if (move.rebind) return
  const record =
    move.phase === "depositSeen" ? move : await readMove(deps, at, move, head(), signal)
  if (record?.phase !== "depositSeen" || !record.deposit) return
  // A deposit an older build's record carried has no message key: its claim tells, and one made
  // early is the move's own fault, left to the next pass.
  const { messageKey } = record.deposit
  if (messageKey && !(await account.messageReady(messageKey))) return
  const lands = at.into?.holding ?? (record.direction === "in" ? at.holding : undefined)
  const destination = lands ? lands.held : at.holding.base
  const { recipient: secret } = account.salts(record.nonce, record.rail)
  const recipient = await claimant(at.routes, account, secret, record.recipientCommitment)
  await account.claim(destination, { ...record.deposit, secret, recipient }, signal)
  await deps.moves.apply(record.id, { type: "claimed", at: deps.now() })
  await bestEffort("balance.unread", deps.refreshBalance())
}

/**
 * Settles one holding's open moves over its route, read once. A move's own fault, in its reads or
 * its claim, is logged and left to the next pass: it never holds back another move or the cadence.
 * The route and the head are every move's reads, so their failure fails the pass.
 */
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
    // An abort is the pass's end, not a move's fault.
    signal.throwIfAborted()
    await bestEffort("unknown", settle(move))
  }
  signal.throwIfAborted()
}

/** Settles the rail's open moves among `open`; resolves to how many it served and what failed. */
async function settleRail<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: SettleDeps,
  account: MovesAccount,
  rail: RailPorts<H, R, Q>,
  open: readonly MoveRecord[],
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<{ served: number; failures: unknown[] }> {
  const { routes } = rail
  const holdings = railHoldings(rail)
  // A swap's destination route is read once a pass, as each holding's is.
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

/**
 * One pass over every open move, each holding's route read once. Every port reads the same L1,
 * whose head is read once a pass. A holding whose route or head read fails leaves the others their
 * pass; the first such failure then fails it, as does a move no bound rail serves.
 */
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

/**
 * Settles the open moves every 10 s once the first balance is in, and every 30 s in a hidden tab,
 * so a move the user left running still ends; a failed pass backs off.
 */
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
