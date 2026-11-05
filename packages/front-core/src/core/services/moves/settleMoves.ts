import type { MoveEvent, MoveRecord } from "../../../engine/moveTransition"
import { task } from "../../../engine/runtime"
import type { Resource } from "../../../engine/resource"
import type { Needs, RunCtx, Task } from "../../../engine/runtime"
import type { After, Milestones } from "../../../engine/milestones"
import type { MovesDeps } from "./moveFlows"
import { readyHolding } from "../holdings/listHoldings"
import { replayMoves } from "./replayMoves"

export type SettleDeps = Pick<
  MovesDeps,
  "listed" | "adapters" | "routes" | "account" | "moves" | "withdrawals"
>

export const MOVES_SETTLE_EVERY_MS = 10_000

/** Carries one move through every phase the chain allows. */
async function settleMove(deps: SettleDeps, move: MoveRecord): Promise<void> {
  const { routes, account, moves } = deps
  let record = move
  const apply = async (event: MoveEvent) => {
    record = (await moves.apply(move.id, event)) ?? record
  }
  const holding = readyHolding(deps.listed, move.featureId)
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
    const route = await routes.read(holding, deps.adapters)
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
      await apply({ type: "observed", terms: await routes.limits(route) })
    }
  }
  if (record.phase === "depositSeen" && record.deposit) {
    await account.claim({ in: holding.held, out: holding.base }[move.direction], {
      ...record.deposit,
      secret: account.salts(move.nonce).recipient,
    })
    await apply({ type: "claimed" })
  }
}

/**
 * One pass over every open move. A move whose read or claim fails leaves the others their pass;
 * the first failure then rejects it, and the runtime backs the task off.
 */
export async function settleMoves(deps: SettleDeps, signal?: AbortSignal): Promise<void> {
  await Promise.all([deps.moves.ready, deps.withdrawals.ready])
  let failure: { error: unknown } | undefined
  for (const move of await deps.moves.open()) {
    if (signal?.aborted) return
    try {
      await settleMove(deps, move)
    } catch (error) {
      failure ??= { error }
    }
  }
  if (failure) throw failure.error
}

export interface MovesTaskNeeds {
  /** The tasks run while it is ready to claim. */
  wallet: Resource<unknown>
  /** Marks `movesReplayed` once the first replay ran. */
  milestones?: Pick<Milestones, "mark">
}

export interface MovesPasses {
  /** One settle pass over every open move. */
  settle(signal?: AbortSignal): Promise<void>
  /** Rebuilds the moves this device has no record of, then settles. */
  replay(signal?: AbortSignal): Promise<void>
}

/** The passes over `deps`. They run one at a time, so no deposit is claimed twice at once. */
export function movesPasses(deps: SettleDeps): MovesPasses {
  let passes: Promise<void> = Promise.resolve()
  const oneAtATime = (pass: () => Promise<void>) => (passes = passes.then(pass, pass))
  return {
    settle: (signal) => oneAtATime(() => settleMoves(deps, signal)),
    replay: (signal) =>
      oneAtATime(async () => {
        await replayMoves(deps, signal)
        await settleMoves(deps, signal)
      }),
  }
}

export const MOVES_REPLAY_AFTER: After = {
  firstBalance: true,
  depositsReplayed: { whenCatchingUp: 0 },
}
export const MOVES_REPLAY_BACKOFF = { baseMs: 30_000, maxMs: 60 * 60_000 }

/**
 * `movesReplay` rebuilds the moves this device has no record of and claims them, once per
 * session, then marks `movesReplayed`; `replay` absent has none to rebuild.
 */
export function movesReplayTask<N extends Needs>(
  needs: N,
  replay: (ctx: RunCtx<N>) => Promise<void> | undefined,
  milestones?: Pick<Milestones, "mark">,
): Task {
  return task("movesReplay", {
    needs,
    after: MOVES_REPLAY_AFTER,
    every: "once",
    backoff: MOVES_REPLAY_BACKOFF,
    async run(ready) {
      try {
        await replay(ready)
      } finally {
        if (!ready.signal.aborted) milestones?.mark("movesReplayed")
      }
    },
  })
}

/**
 * The moves' runtime tasks: the replay, and `movesSettle`, which carries every open move
 * on. The withdrawal tracker, which they read, runs beside them.
 */
export function movesTasks(passes: MovesPasses, needs: MovesTaskNeeds): Task[] {
  const { wallet, milestones } = needs
  return [
    task("movesSettle", {
      needs: { wallet },
      every: MOVES_SETTLE_EVERY_MS,
      backoff: { baseMs: 5_000, maxMs: 60 * 60_000 },
      run: ({ signal }) => passes.settle(signal),
    }),
    movesReplayTask({ wallet }, ({ signal }) => passes.replay(signal), milestones),
  ]
}
