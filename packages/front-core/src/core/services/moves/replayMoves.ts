// A fresh device has no record of the account's moves, so the deposits they made count in no
// balance until each is claimed. The burns' recovery events carry each move's nonce, which derives
// the deposit's claim secret.
import type { OxideBridge } from "@obsidion/core/oxide"
import type { Milestones } from "../../../engine/milestones"
import type {
  MoveDirection,
  MoveEvent,
  MoveQuote,
  ReplayedMove,
} from "../../../engine/moveTransition"
import { loadRecords } from "../../../engine/persistentStore"
import { task, type Task } from "../../../engine/runtime"
import type { Service } from "../../../engine/service"
import { chainEvents, type MovesDeps } from "./settleMoves"
import type {
  MoveBurn,
  MovePorts,
  MoveRoute,
  MoveRoutes,
  MovesAccount,
  RailPorts,
  RouteHolding,
} from "./types"

/** An L2 block's time may run ahead of L1's clock: the deposit search starts this much before. */
export const REPLAY_CLOCK_MARGIN_MS = 60 * 60_000
const lower = (hex: string) => hex.toLowerCase()
const REPLAY_BACKOFF = { baseMs: 30_000, maxMs: 60 * 60_000 }

/** The record a burn rebuilds, burned, before the chain's events carry it on. */
function burnedMove(
  holding: RouteHolding,
  direction: MoveDirection,
  burn: MoveBurn,
  scanFrom: bigint,
): ReplayedMove {
  const { txHash, timestampMs, withdrawalId, amount, nonce, recipientCommitment, ...rail } = burn
  return {
    ...rail,
    id: `replayed-${txHash}`,
    holdingId: holding.id,
    direction,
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

/** The holding and direction whose move `burn`, read from `bridge`, is. */
function ownerOf<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  routes: MoveRoutes<H, R, Q>,
  routed: readonly { holding: H; route: R }[],
  bridge: OxideBridge,
  burn: MoveBurn,
) {
  for (const { holding, route } of routed) {
    for (const direction of ["in", "out"] as const) {
      const source = direction === "in" ? holding.base : holding.held
      if (lower(source.portal) !== lower(bridge.portal)) continue
      if (routes.owns(route, burn)) return { holding, route, direction, burn }
    }
  }
  return undefined
}

/** Writes the rail's moves that no record holds; resolves to how many. */
async function replayRail<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
  deps: MovesDeps,
  account: MovesAccount,
  { routes, holdings }: RailPorts<H, R, Q>,
  known: Set<string>,
  head: () => Promise<bigint>,
  signal: AbortSignal,
): Promise<number> {
  const routed: { holding: H; route: R }[] = []
  for (const holding of holdings) routed.push({ holding, route: await routes.read(holding) })
  const sources = holdings.flatMap((h) => [h.base, h.held])
  const bridges = sources.filter(
    (b, i) => sources.findIndex((o) => lower(o.portal) === lower(b.portal)) === i,
  )
  let written = 0
  for (const bridge of bridges) {
    for (const read of await account.moveBurns(bridge, routes.rail)) {
      if (signal.aborted) return written
      if (known.has(lower(read.nonce))) continue
      const owner = ownerOf(routes, routed, bridge, read)
      if (!owner) continue
      const { holding, route, direction, burn } = owner
      const { recipient } = account.salts(burn.nonce, burn.rail)
      // Another account's move: its deposit opens to a secret this one does not hold.
      const commitment = await routes.commitment(recipient, account.address)
      if (lower(commitment) !== lower(burn.recipientCommitment)) continue
      const scanFrom = await routes.blockAt(burn.timestampMs - REPLAY_CLOCK_MARGIN_MS)
      const move = burnedMove(holding, direction, burn, scanFrom)
      const at = deps.now()
      const chain = await chainEvents(
        { routes, route },
        move,
        burn,
        move.withdrawalId,
        await head(),
        at,
      )
      const events: MoveEvent[] = [{ type: "replayed", record: move }, ...chain]
      await deps.db.write(async (w) => {
        for (const event of events) await deps.moves.apply(move.id, event, w)
      })
      known.add(lower(burn.nonce))
      written++
    }
  }
  return written
}

/**
 * Writes every move the account's burns made that no record holds, each with what L1 shows of it
 * in one write: its release, its route's run or recovery, and its deposit, from the first range of
 * its search. Each port reads its rail's burns from the holdings' bridges and says which are its
 * own. A burn the node has not indexed is read on a later pass; a move's record is never removed.
 * Resolves to the moves written.
 */
export async function replayPass(
  deps: MovesDeps,
  ports: MovePorts,
  signal: AbortSignal,
): Promise<number> {
  await deps.moves.ready
  const known = new Set((await loadRecords(deps.moves.view)).map((r) => lower(r.nonce)))
  let read: Promise<bigint> | undefined
  let written = 0
  for (const bound of ports.rails) {
    const head = () => (read ??= bound(({ routes }) => routes.head()))
    written += await bound((rail) => replayRail(deps, ports.account, rail, known, head, signal))
  }
  return written
}

/**
 * Rebuilds the account's moves once per session, after the first balance and the deposits' replay,
 * then marks `movesReplayed`. A failed pass backs off; the milestone's own bound stops the boot
 * waiting on it.
 */
export function replayMoves(
  deps: MovesDeps & { ports: Service<MovePorts>; milestones: Pick<Milestones, "mark"> },
): Task {
  return task("replayMoves", {
    needs: { ports: deps.ports },
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: REPLAY_BACKOFF,
    async run({ ports, signal }) {
      await replayPass(deps, ports, signal)
      if (!signal.aborted) deps.milestones.mark("movesReplayed")
    },
  })
}
