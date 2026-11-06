import { MOVE_RAILS } from "@obsidion/core/oxide"
import type { Hash } from "viem"
import { WalletError } from "../../../engine/errors"
import type { MoveEvent, MoveRecord } from "../../../engine/moveTransition"
import { task } from "../../../engine/runtime"
import type { Needs, RunCtx, Task } from "../../../engine/runtime"
import type { After, Milestones } from "../../../engine/milestones"
import { routesOf } from "./moveFlows"
import type { MovesDeps } from "./moveFlows"
import { readyHolding } from "../holdings/listHoldings"
import { replayMoves } from "./replayMoves"
import { scanRange, scannedTo } from "./scanCursor"
import type { MoveRoutes } from "./types"

export type SettleDeps = Pick<
  MovesDeps,
  "listed" | "adapters" | "routesFor" | "account" | "moves" | "withdrawals"
>

export const MOVES_SETTLE_EVERY_MS = 10_000

/** Any bound port: every port reads the same L1. */
export function somePort(deps: Pick<MovesDeps, "routesFor">): MoveRoutes {
  for (const rail of MOVE_RAILS) {
    const routes = deps.routesFor(rail)
    if (routes) return routes
  }
  throw new WalletError("invariant", "no move port is bound")
}

/** Carries one move through every phase the chain allows; `head` bounds its deposit search. */
async function settleMove(deps: SettleDeps, move: MoveRecord, head: bigint): Promise<void> {
  const { account, moves } = deps
  let record = move
  const apply = async (event: MoveEvent) => {
    record = (await moves.apply(move.id, event)) ?? record
  }
  const holding = readyHolding(deps.listed, move.featureId)
  const routes = routesOf(deps, holding)
  const { direction } = move
  let releasing = false
  if (record.phase === "burning" || record.phase === "burned") {
    // Spent: the release paid the target. On the escrow rail the route runs only when someone
    // runs the escrow, so until then the move waits as burned, where a stalled one reads.
    let spent = false
    let releaseTx: Hash | undefined
    if (record.replayedFrom !== undefined && record.withdrawalId !== undefined) {
      // Burned on another device: no withdrawal record; the source portal says if it released.
      const route = await routes.read(holding, deps.adapters)
      spent = await routes.released(route, direction, record.withdrawalId)
    } else {
      const withdrawal = await deps.withdrawals.get(move.id)
      // The burn sequence drops a seed it never sent. A burn a reorg dropped can still revive.
      if (!withdrawal || (withdrawal.phase === "failed" && !withdrawal.droppedBurn)) {
        const failure = withdrawal?.failure ?? { code: "withdrawal.interrupted" as const }
        await apply({ type: "failed", failure })
        return
      }
      if (withdrawal.phase === "failed") return
      if (withdrawal.blockNumber !== undefined) await apply({ type: "burned" })
      spent = withdrawal.phase === "done"
      releaseTx = withdrawal.l1TxHash
      releasing = withdrawal.phase === "finalizing_l1"
    }
    if (spent) {
      const route = await routes.read(holding, deps.adapters)
      // One bounded range per pass, from the cursor; a found outcome leaves the cursor for the
      // deposit search, which starts in the same range.
      const range = scanRange((record.scannedTo ?? record.scanFrom - 1n) + 1n, head)
      const outcome = range && (await routes.outcome(route, record, range))
      if (outcome?.kind === "ran") {
        await apply({ type: "released", ...(releaseTx ? { txHash: releaseTx } : {}) })
      } else if (outcome?.kind === "recovered") {
        // Recovered from another device, or before this one applied its own recovery.
        await apply({ type: "recovered", txHash: outcome.txHash, to: outcome.to })
        return
      } else {
        const settled = range && scannedTo(record.scanFrom, range.to, head)
        if (settled !== undefined) await apply({ type: "scanned", to: settled })
        await apply({ type: "observed", limits: await routes.limits(route) })
        return
      }
    } else if (record.replayedFrom !== undefined) {
      const route = await routes.read(holding, deps.adapters)
      await apply({ type: "observed", limits: await routes.limits(route) })
      return
    }
  }
  if (releasing || record.phase === "released") {
    const route = await routes.read(holding, deps.adapters)
    const range = scanRange((record.scannedTo ?? record.scanFrom - 1n) + 1n, head)
    const deposit =
      range &&
      (await routes.findDeposit(route, {
        direction,
        recipientCommitment: move.recipientCommitment,
        fromBlock: range.from,
        toBlock: range.to,
      }))
    if (deposit) {
      const { inboxIndex, amount, messageKey } = deposit
      const seen = { inboxIndex, amount, messageKey }
      await apply({ type: "depositSeen", txHash: deposit.txHash, deposit: seen })
    } else {
      const settled = range && scannedTo(record.scanFrom, range.to, head)
      if (settled !== undefined) await apply({ type: "scanned", to: settled })
      if (releasing) await apply({ type: "observed", limits: await routes.limits(route) })
    }
  }
  if (record.phase === "depositSeen" && record.deposit) {
    await account.claim({ in: holding.held, out: holding.base }[direction], {
      ...record.deposit,
      secret: account.salts(move.nonce, holding.rail).recipient,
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
  const open = await deps.moves.open()
  if (open.length === 0) return
  const head = await somePort(deps).head()
  let failure: { error: unknown } | undefined
  for (const move of open) {
    if (signal?.aborted) return
    try {
      await settleMove(deps, move, head)
    } catch (error) {
      failure ??= { error }
    }
  }
  if (failure) throw failure.error
}

export interface MovesPasses {
  /** One settle pass over every open move. */
  settle(signal?: AbortSignal): Promise<void>
  /** Rebuilds the moves this device has no record of, then settles. */
  replay(signal?: AbortSignal): Promise<void>
  /** Runs `work` after the passes before it and before the ones after: a recovery is one. */
  exclusive<T>(work: () => Promise<T>): Promise<T>
}

/**
 * The passes over `deps`. They run one at a time, so no deposit is claimed twice at once and no
 * pass settles a move while its recovery is sent.
 */
export function movesPasses(deps: SettleDeps): MovesPasses {
  let passes: Promise<unknown> = Promise.resolve()
  const settled = () => undefined
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const run = passes.then(work, work)
    // The chain only orders the work; each caller handles its own failure.
    passes = run.then(settled, settled)
    return run
  }
  return {
    settle: (signal) => exclusive(() => settleMoves(deps, signal)),
    replay: (signal) =>
      exclusive(async () => {
        await replayMoves(deps, signal)
        await settleMoves(deps, signal)
      }),
    exclusive,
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
