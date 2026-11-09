// A fresh device has no record of the account's moves, so the deposits they made count in no balance
// until each is claimed. The burns' recovery events carry each move's nonce, which derives the
// deposit's claim secret.
import type { OxideBridge } from "@obsidion/core/oxide"
import type { Milestones } from "../../../engine/milestones"
import type {
  MoveDirection,
  MoveEvent,
  MoveRail,
  ReplayedMove,
} from "../../../engine/moveTransition"
import { loadRecords } from "../../../engine/persistentStore"
import { task, type Task } from "../../../engine/runtime"
import type { Service } from "../../../engine/service"
import { chainEvents, type MovesDeps } from "./settleMoves"
import type { MoveBurn, MovePorts, RouteHolding } from "./types"

/** An L2 block's time may run ahead of L1's clock: the deposit search starts this much before. */
export const REPLAY_CLOCK_MARGIN_MS = 60 * 60_000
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

/**
 * Writes every move the account's burns made that no record holds, each with what L1 shows of it
 * in one write: its release, its route's run or recovery, and its deposit, from the first range of
 * its search. Each port reads its rail's burns from the holdings' bridges and says which are its
 * own. Resolves to the moves written.
 */
export async function replayPass(
  deps: MovesDeps,
  ports: MovePorts,
  signal: AbortSignal,
): Promise<number> {
  const { account } = ports
  await deps.moves.ready
  const known = new Set((await loadRecords(deps.moves.view)).map((r) => r.nonce.toLowerCase()))
  const read = new Map<string, Promise<MoveBurn[]>>()
  const burnsOf = (bridge: OxideBridge, rail: MoveRail) => {
    const key = `${rail}:${bridge.portal.toLowerCase()}`
    const burns = read.get(key) ?? account.moveBurns(bridge, rail)
    read.set(key, burns)
    return burns
  }
  let head: Promise<bigint> | undefined
  let written = 0
  for (const holding of ports.holdings) {
    const routes = ports.routes[holding.rail]
    if (!routes) continue
    const route = await routes.read(holding)
    for (const direction of ["in", "out"] as const) {
      const source = direction === "in" ? holding.base : holding.held
      for (const burn of await burnsOf(source, holding.rail)) {
        if (signal.aborted) return written
        if (known.has(burn.nonce.toLowerCase()) || !routes.owns(route, burn)) continue
        const { recipient } = account.salts(burn.nonce, holding.rail)
        // Another account's move: its deposit opens to a secret this one does not hold.
        const commitment = await routes.commitment(recipient, account.address)
        if (commitment.toLowerCase() !== burn.recipientCommitment.toLowerCase()) continue
        const scanFrom = await routes.blockAt(burn.timestampMs - REPLAY_CLOCK_MARGIN_MS)
        const move = burnedMove(holding, direction, burn, scanFrom)
        const at = deps.now()
        const chain = await chainEvents(
          { routes, route },
          move,
          move.withdrawalId,
          await (head ??= routes.head()),
          at,
        )
        const events: MoveEvent[] = [{ type: "replayed", record: move }, ...chain]
        await deps.db.write(async (w) => {
          for (const event of events) await deps.moves.apply(move.id, event, w)
        })
        known.add(burn.nonce.toLowerCase())
        written++
      }
    }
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
