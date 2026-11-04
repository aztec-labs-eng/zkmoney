import type { PositionMoveEvent, PositionMoveRecord } from "../../../engine/positionMoveTransition"
import { task } from "../../../engine/runtime"
import type { Resource } from "../../../engine/resource"
import type { Task } from "../../../engine/runtime"
import type { Milestones } from "../../../engine/milestones"
import type { PositionsDeps } from "./positionMoveFlows"
import { readyPosition } from "./listPositions"
import { replayPositionMoves } from "./replayPositionMoves"

export type SettleDeps = Pick<
  PositionsDeps,
  "listed" | "conversions" | "routes" | "account" | "moves" | "withdrawals"
>

export const POSITIONS_SETTLE_EVERY_MS = 10_000

/** Carries one move through every phase the chain allows. */
async function settleMove(deps: SettleDeps, move: PositionMoveRecord): Promise<void> {
  const { routes, account, moves } = deps
  let record = move
  const apply = async (event: PositionMoveEvent) => {
    record = (await moves.apply(move.id, event)) ?? record
  }
  const position = readyPosition(deps.listed, move.featureId)
  let releasing = false
  if (record.phase === "burning" || record.phase === "burned") {
    const withdrawal = await deps.withdrawals.get(move.id)
    // The burn sequence drops a seed it never sent. A burn a reorg dropped can still revive.
    if (!withdrawal || (withdrawal.phase === "failed" && !withdrawal.droppedBurn)) {
      const failure = withdrawal?.failure ?? { code: "withdrawal.interrupted" as const }
      await apply({ type: "failed", failure })
      return
    }
    if (withdrawal.phase === "failed") return
    if (withdrawal.blockNumber !== undefined) await apply({ type: "burned" })
    if (withdrawal.phase === "done") await apply({ type: "released", txHash: withdrawal.l1TxHash })
    releasing = withdrawal.phase === "finalizing_l1"
  }
  if (releasing || record.phase === "released") {
    const route = await routes.read(position, deps.conversions)
    const deposit = await routes.findDeposit(route, {
      direction: move.direction,
      recipientCommitment: move.recipientCommitment,
      fromBlock: move.scanFrom,
    })
    if (deposit) {
      const { inboxIndex, amount, messageKey } = deposit
      const seen = { inboxIndex, amount, messageKey }
      await apply({ type: "depositSeen", txHash: deposit.txHash, deposit: seen })
    } else if (releasing) {
      await apply({ type: "observed", vault: await routes.limits(route) })
    }
  }
  if (record.phase === "depositSeen" && record.deposit) {
    await account.claim({ in: position.position, out: position.main }[move.direction], {
      ...record.deposit,
      secret: account.salts(move.nonce).recipient,
    })
    await apply({ type: "claimed" })
  }
}

/**
 * One pass over every open move. A failed read or claim rejects the pass, and the runtime backs
 * the task off.
 */
export async function settlePositionMoves(deps: SettleDeps, signal?: AbortSignal): Promise<void> {
  await Promise.all([deps.moves.ready, deps.withdrawals.ready])
  for (const move of await deps.moves.open()) {
    if (signal?.aborted) return
    await settleMove(deps, move)
  }
}

export interface PositionsTaskNeeds {
  /** The tasks run while it is ready to claim. */
  wallet: Resource<unknown>
  /** Marks `movesReplayed` once the first replay ran. */
  milestones?: Pick<Milestones, "mark">
}

/**
 * The positions' runtime tasks. `positionsReplay` rebuilds the moves this device has no record of
 * and claims them, once per session; `positionsSettle` carries every open move on. Their passes run
 * one at a time, so no deposit is claimed twice at once. The withdrawal tracker, which they read,
 * runs beside them.
 */
export function positionsTasks(deps: SettleDeps, needs: PositionsTaskNeeds): Task[] {
  let passes: Promise<void> = Promise.resolve()
  const oneAtATime = (pass: () => Promise<void>) => (passes = passes.then(pass, pass))
  const { wallet, milestones } = needs
  return [
    task("positionsSettle", {
      needs: { wallet },
      every: POSITIONS_SETTLE_EVERY_MS,
      backoff: { baseMs: 5_000, maxMs: 60 * 60_000 },
      run: ({ signal }) => oneAtATime(() => settlePositionMoves(deps, signal)),
    }),
    task("positionsReplay", {
      needs: { wallet },
      after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
      every: "once",
      backoff: { baseMs: 30_000, maxMs: 60 * 60_000 },
      async run({ signal }) {
        try {
          await oneAtATime(async () => {
            await replayPositionMoves(deps, signal)
            await settlePositionMoves(deps, signal)
          })
        } finally {
          if (!signal.aborted) milestones?.mark("movesReplayed")
        }
      },
    }),
  ]
}
