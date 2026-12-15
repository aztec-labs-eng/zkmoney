// A fresh device has no record of the account's moves, so the deposits they made count in no
// balance until each is claimed. The burns' recovery events carry each move's nonce, which derives
// the deposit's claim secret.
import type { OxideBridge } from "@obsidion/core/oxide"
import type { Hex } from "viem"
import { WalletError } from "../../../engine/errors"
import { moveScanRange } from "../../../engine/moves/moveScanCursor"
import type { Milestones } from "../../../engine/runtime/milestones"
import {
  applyMoveEvents,
  endedUnlanded,
  unboundMove,
  type MoveDirection,
  type MoveEvent,
  type MoveQuote,
  type MoveRecord,
  type ReplayedMove,
} from "../../../engine/moves/moveTransition"
import { loadRecords } from "../../../engine/store/persistentStore"
import { derived, memoryStore, type ReadonlyStore } from "../../../engine/store/store"
import type { Withdrawals } from "../../../engine/withdrawals/withdrawals"
import { logger } from "../../../utils/logger"
import { task, within, type Task } from "../../../engine/runtime/runtime"
import type { Service } from "../../../engine/runtime/service"
import type { WithdrawalRecord } from "../bridge/types"
import { boundRails } from "./openMoves"
import { chainEvents, onRail, withInto, type HoldingRoute, type MovesDeps } from "./settleMoves"
import {
  railHoldings,
  type BoundRail,
  type MoveBurn,
  type MovePorts,
  type MoveRoute,
  type MoveRoutes,
  type MovesAccount,
  type RailMove,
  type RailPorts,
  type RouteHolding,
} from "./types"

/** An L2 block's time may run ahead of L1's clock: the deposit search starts this much before. */
export const REPLAY_CLOCK_MARGIN_MS = 60 * 60_000
const lower = (hex: string) => hex.toLowerCase()
const REPLAY_BACKOFF = { baseMs: 30_000, maxMs: 60 * 60_000 }

/**
 * The record a burn rebuilds, burned, before the chain's events carry it on. `into`: a swap's
 * destination.
 */
function burnedMove(
  holding: RouteHolding,
  direction: MoveDirection,
  burn: MoveBurn,
  scanFrom: bigint,
  into: RouteHolding | undefined,
  trade: true | undefined,
): ReplayedMove {
  const { txHash, timestampMs, withdrawalId, amount, nonce, recipientCommitment, ...rail } = burn
  return {
    ...rail,
    id: `replayed-${txHash}`,
    holdingId: holding.id,
    direction,
    ...(trade ? { trade } : {}),
    ...(into ? { intoHoldingId: into.id } : {}),
    amount,
    nonce,
    recipientCommitment,
    scanFrom,
    withdrawalId,
    phase: "burned",
    startTime: timestampMs,
    replayedFrom: txHash,
  }
}

/**
 * The holding and direction whose move `burn`, read from `bridge`, is, and a swap's destination.
 * A swap burns its source's held token, so it is a move out of the holding `bridge` holds. Only
 * the rail's own holdings move in and out; `vaultSwapped` adds those it only swaps.
 */
function ownerOf<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  routes: MoveRoutes<H, R, Q>,
  routed: readonly { holding: H; route: R }[],
  vaultSwapped: readonly { holding: H; route: R }[],
  bridge: OxideBridge,
  burn: MoveBurn,
) {
  for (const { holding, route } of routed) {
    for (const direction of ["in", "out"] as const) {
      const source = direction === "in" ? holding.base : holding.held
      if (lower(source.portal) !== lower(bridge.portal)) continue
      if (routes.owns(route, burn)) return { holding, route, direction, burn, into: undefined }
    }
  }
  const vaultSwaps = routes.vaultSwap
  if (!vaultSwaps) return undefined
  for (const from of vaultSwapped) {
    if (lower(from.holding.held.portal) !== lower(bridge.portal)) continue
    for (const to of vaultSwapped) {
      if (to.holding.id === from.holding.id || !vaultSwaps.owns(from.route, to.route, burn))
        continue
      return { ...from, direction: "out" as const, burn, into: { ...to, vaultSwaps } }
    }
  }
  return undefined
}

/**
 * What a replay pass wrote, whether a burn it needs was not yet indexed, and how many burns it
 * skipped: no holding's route owns them, or their deposit does not open to this account's secret.
 */
export interface ReplayResult {
  written: number
  unread: boolean
  skipped: number
}

/** Whether a move's burn landed, as this device's record of it reads. */
const burnLanded = (burn: WithdrawalRecord | undefined) =>
  burn !== undefined && burn.phase !== "failed" && burn.blockNumber !== undefined

/** The moves ended failed or dropped whose burn this device has since seen land. */
async function landedEnded(deps: MovesDeps, saved: readonly MoveRecord[]) {
  const landed: MoveRecord[] = []
  for (const move of saved.filter(endedUnlanded)) {
    const { withdrawalLocalId: localId } = move
    if (localId !== undefined && burnLanded(await deps.withdrawals.get(localId))) landed.push(move)
  }
  return landed
}

function skip(result: ReplayResult, burn: MoveBurn, why: string) {
  result.skipped++
  logger.warn(`[replayMoves] skipped burn ${burn.txHash}: ${why}`)
}

/**
 * What L1 shows of `move` from its burn on, read a bounded range at a time until the route has run
 * or been recovered, or the search is at `head`.
 */
async function readFromBurn<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  at: HoldingRoute<H, R, Q>,
  move: MoveRecord & RailMove<H["rail"]>,
  withdrawalId: Hex,
  head: bigint,
  now: number,
  signal: AbortSignal,
): Promise<MoveEvent[]> {
  const events: MoveEvent[] = []
  let read = unboundMove(move)
  for (;;) {
    const range = moveScanRange(read, head)
    const next = await chainEvents(at, read, move, withdrawalId, head, now, signal)
    const moved = applyMoveEvents(read, next)
    events.push(...next)
    const stalled = moved.scannedTo === read.scannedTo && moved.phase === read.phase
    if (moved.phase !== "burned" || stalled || !range || range.to >= head) return events
    read = moved
  }
}

/**
 * Reads each of the rail's moves an older build flagged to rebind again from its burn on, and
 * applies what L1 shows of it: a deposit it rebinds is the settle pass's to claim, and a route that
 * has not run since the release is searched for again. A move whose holding or swap destination
 * the rail no longer serves, whose burn's withdrawal does not read, or whose read falls short of
 * its release stays flagged for a later pass. One move's failed read never holds back another's;
 * the first fails the pass once every move is read.
 */
async function rebindRail<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: MovesDeps,
  routes: MoveRoutes<H, R, Q>,
  served: readonly { holding: H; route: R }[],
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<void> {
  const holdings = served.map(({ holding }) => holding)
  const failures: unknown[] = []
  for (const move of await loadRecords(deps.moves.view)) {
    signal.throwIfAborted()
    if (!move.rebind || !onRail(move, routes.rail)) continue
    const from = served.find(({ holding }) => holding.id === move.holdingId)
    const localId = move.withdrawalLocalId
    const withdrawalId =
      move.withdrawalId ?? (localId && (await deps.withdrawals.get(localId))?.withdrawalId)
    if (!from || !withdrawalId) continue
    try {
      const at = await withInto({ ...from, routes }, move, holdings, routes.read)
      // Its destination unserved, a swap's run cannot be read: the rebind waits for it.
      if (move.intoHoldingId !== undefined && !at.into) continue
      const events = await readFromBurn(at, move, withdrawalId, await head(), deps.now(), signal)
      await deps.moves.apply(move.id, { type: "rebound", events })
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}

/** Writes the rail's moves that no record holds, or that one holds as ended before its burn landed. */
async function replayRail<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: MovesDeps,
  account: MovesAccount,
  rail: RailPorts<H, R, Q>,
  known: Set<string>,
  landed: readonly MoveRecord[],
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<ReplayResult> {
  const { routes, holdings } = rail
  const vaultSwapped: { holding: H; route: R }[] = []
  for (const holding of railHoldings(rail))
    vaultSwapped.push({ holding, route: await routes.read(holding) })
  const routed = vaultSwapped.filter(({ holding }) => holdings.includes(holding))
  // A holding the rail only swaps burns on its held bridge alone.
  const sources = [
    ...holdings.flatMap((h) => [h.base, h.held]),
    ...(rail.vaultSwapOnly ?? []).map((h) => h.held),
  ]
  const bridges = sources.filter(
    (b, i) => sources.findIndex((o) => lower(o.portal) === lower(b.portal)) === i,
  )
  const result: ReplayResult = { written: 0, unread: false, skipped: 0 }
  for (const bridge of bridges) {
    const { burns, unread } = await account.moveBurns(bridge, routes.rail)
    result.unread ||= unread
    for (const read of burns) {
      if (signal.aborted) return result
      if (known.has(lower(read.nonce))) continue
      const owner = ownerOf(routes, routed, vaultSwapped, bridge, read)
      if (!owner) {
        skip(result, read, "no holding's route owns it")
        continue
      }
      const { holding, route, direction, burn, into } = owner
      const { recipient } = account.salts(burn.nonce, burn.rail)
      const commitment = await routes.commitment(recipient, account.address)
      if (lower(commitment) !== lower(burn.recipientCommitment)) {
        skip(result, read, "its deposit does not open to this account's secret")
        continue
      }
      const scanFrom = await routes.blockAt(burn.timestampMs - REPLAY_CLOCK_MARGIN_MS)
      const move = burnedMove(holding, direction, burn, scanFrom, into?.holding, routes.trade)
      const at = deps.now()
      const chain = await chainEvents(
        { routes, route, into },
        move,
        burn,
        move.withdrawalId,
        await head(),
        at,
        signal,
      )
      const events: MoveEvent[] = [{ type: "replayed", record: move }, ...chain]
      const wrote = await deps.db.write(async (w) => {
        // Writes run one at a time, so a move `add` or `withdraw` saved during the reads is here.
        const saved = await loadRecords(deps.moves.view)
        const held = saved.filter((r) => lower(r.nonce) === lower(burn.nonce))
        if (held.some((r) => !endedUnlanded(r))) return false
        for (const event of events) await deps.moves.apply(held[0]?.id ?? move.id, event, w)
        return true
      })
      known.add(lower(burn.nonce))
      if (wrote) result.written++
    }
  }
  // A burn this device saw land that the node does not list yet is read on a later pass.
  const served = (m: MoveRecord) => vaultSwapped.some(({ holding }) => holding.id === m.holdingId)
  if (landed.some((m) => m.rail === routes.rail && served(m) && !known.has(lower(m.nonce))))
    result.unread = true
  await rebindRail(deps, routes, vaultSwapped, head, signal)
  return result
}

/**
 * Writes every move the account's burns made that no record holds, each with what L1 shows of it
 * in one write: its release, its route's run or recovery, and its deposit, from the first range of
 * its search. A move this device ended failed or dropped, as it read its burn, is reopened under
 * its own id once its burn is on chain. Each port reads its rail's burns from the holdings'
 * bridges and says which are its own. A burn the node has not indexed, or one of such a move that
 * this device saw land and the node does not list yet, is read on a later pass; a move's record is
 * never removed.
 */
export async function replayPass(
  deps: MovesDeps,
  ports: MovePorts,
  signal: AbortSignal,
): Promise<ReplayResult> {
  await deps.moves.ready
  const saved = await loadRecords(deps.moves.view)
  const known = new Set(saved.filter((r) => !endedUnlanded(r)).map((r) => lower(r.nonce)))
  const landed = await landedEnded(deps, saved)
  let read: Promise<bigint> | undefined
  const result: ReplayResult = { written: 0, unread: false, skipped: 0 }
  for (const bound of ports.rails.get()) {
    const head = () => (read ??= bound(({ routes }) => routes.head()))
    const rail = await bound((r) => replayRail(deps, ports.account, r, known, landed, head, signal))
    result.written += rail.written
    result.unread ||= rail.unread
    result.skipped += rail.skipped
  }
  return result
}

/** The local ids of the burns of moves ended failed or dropped that this device has seen land. */
function landedBurns(deps: {
  moves: MovesDeps["moves"]
  withdrawals: Pick<Withdrawals, "list">
}): ReadonlyStore<string> {
  return derived([deps.moves.view, deps.withdrawals.list], (moves, burns) => {
    const ended = new Set(moves.records.filter(endedUnlanded).map((m) => m.withdrawalLocalId))
    const landed = burns.records.filter((b) => ended.has(b.localId) && burnLanded(b))
    return landed
      .map((b) => b.localId)
      .sort()
      .join()
  })
}

export interface MovesReplay {
  task: Task
  /**
   * Whether a pass read every burn on each rail bound now, the landed burns of ended moves included.
   * False until the first such pass, after a pass that met a burn the node has not indexed, and from
   * a rail's binding or a landed burn's sighting until a pass reads it.
   */
  replayed: ReadonlyStore<boolean>
}

/**
 * Rebuilds the account's moves once per session, after the first balance and the deposits' replay.
 * It then wakes `settle` and waits for its run, which claims the replayed deposits, so the boot sync
 * ends with them in, and marks `movesReplayed`. A failed pass backs off, as does one that met a burn
 * the node has not indexed, until a pass reads every burn; the milestone's own bound stops the boot
 * waiting on it, so only `replayed` says the moves are all in. A rail bound later, such as a vault
 * the account is found to hold, replays again, and so does a burn of a move ended failed or dropped
 * that this device sees land, as an older build's can, so the move is reopened without a reload.
 */
export function replayMoves(
  deps: MovesDeps & {
    withdrawals: Pick<Withdrawals, "get" | "list">
    ports: Service<MovePorts>
    milestones: Pick<Milestones, "mark">
    settle: Task
  },
): MovesReplay {
  const rails = boundRails(deps.ports)
  const landed = landedBurns(deps)
  const cleanPass = memoryStore<{ rails: readonly BoundRail[]; landed: string } | undefined>(
    undefined,
  )
  const replay = task("replayMoves", {
    needs: { ports: deps.ports },
    on: { rails, landed },
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: REPLAY_BACKOFF,
    async run({ ports, rails: passRails, landed: passLanded, signal, wake }) {
      const { unread } = await replayPass(deps, ports, signal)
      await within(wake(deps.settle), "replayMoves", { signal })
      if (signal.aborted) return
      deps.milestones.mark("movesReplayed")
      if (unread) throw new WalletError("scan.incomplete", "a move's burn is not indexed yet")
      cleanPass.set({ rails: passRails, landed: passLanded })
    },
  })
  return {
    task: replay,
    replayed: derived(
      [cleanPass.readonly, rails, landed],
      (pass, bound, seen) => pass !== undefined && pass.rails === bound && pass.landed === seen,
    ),
  }
}
