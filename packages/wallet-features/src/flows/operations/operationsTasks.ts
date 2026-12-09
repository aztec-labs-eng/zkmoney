/**
 * The session's tasks for user transactions: the prover's stages mark the records they prove, and
 * once the wallet is ready, whatever an earlier tab left `local` ends with its flow's record, and
 * `sent` operations settle from the chain.
 */
import { bestEffort } from "@obsidion/core/errors"
import {
  loadRecords,
  sendOperations,
  task,
  type BackupRotations,
  type Operations,
  type PayDetailsStore,
  type Prover,
  type ProvingProgress,
  type ReadonlyStore,
  type Service,
  type SessionCore,
  type Splits,
  type Task,
  type Withdrawals,
} from "@obsidion/front-core/headless"

const RESOLVE_SENT_MS = 10_000

/** A session's operation tasks, which the front lists where they run. */
export interface OperationsWork {
  /** Writes from the session's own stores, so it runs with no wallet. */
  provingMarks: Task
  settle: Task
  interruptedSweep: Task
}

/**
 * What the operation tasks read of the front's page: its prover's stages, its clock, and when it
 * became the active tab.
 */
export interface OperationsPage {
  prover: Pick<Prover, "progress">
  activeSince: ReadonlyStore<number>
  now: () => number
}

/**
 * The session's withdrawals and its operations, and a signed-in session's backup rotations, splits
 * and pay details.
 */
interface Stores {
  withdrawals: Withdrawals
  operations: Operations
  backupRotations: Pick<BackupRotations, "view"> | null
  splits: Pick<Splits, "view"> | null
  payDetails: Pick<PayDetailsStore, "view"> | null
}

/** Builds a session's operation tasks over its core and its page's prover, clock and active time. */
export function operationsWork(core: SessionCore, page: OperationsPage): OperationsWork {
  const { deps, withdrawals, operations, backupRotations, splits, payDetails } = core
  const { wallet } = deps
  return {
    provingMarks: provingMarks(page.prover.progress, operations),
    settle: operationsSettle({ wallet, operations }),
    interruptedSweep: interruptedSweep({
      wallet,
      withdrawals,
      operations,
      backupRotations,
      splits,
      payDetails,
      activeSince: () => page.activeSince.get(),
      now: page.now,
    }),
  }
}

/**
 * Marks the session's operations from the prover's stages: every proof reports a stage under its
 * operation's id, after the passkey signed. It runs while the page is hidden too, so a proof begun
 * there is marked, and a reload fails its record rather than dropping it. A failed write runs again
 * after 1 s, doubling to a minute.
 */
export function provingMarks(
  progress: ReadonlyStore<ProvingProgress>,
  operations: Pick<Operations, "apply">,
): Task {
  let marked = progress.get().stages
  return task("provingMarks", {
    needs: {},
    on: { progress },
    every: "once",
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    run: async ({ progress: { stages } }) => {
      const changed = Object.entries(stages).filter(([id, entry]) => marked[id] !== entry)
      await Promise.all(
        changed.map(([id, entry]) => operations.apply(id, { type: "proving", at: entry.at })),
      )
      marked = stages
    },
  })
}

/** Settles `sent` operations from the chain every 10 s while the page is visible. */
export function operationsSettle({
  wallet,
  operations,
}: {
  wallet: Service<{ node: Parameters<Operations["resolveSent"]>[0] }>
  operations: Pick<Operations, "resolveSent">
}): Task {
  return task("operationsSettle", {
    needs: { wallet },
    every: RESOLVE_SENT_MS,
    run: async ({ wallet }) =>
      void (await bestEffort("unknown", operations.resolveSent(wallet.node))),
  })
}

/** Ends what an earlier tab left before submit, once per session: {@link recoverInterrupted}. */
export function interruptedSweep({
  wallet,
  activeSince,
  now,
  ...stores
}: Stores & { wallet: Service<unknown>; activeSince: () => number; now: () => number }): Task {
  return task("interruptedSweep", {
    needs: { wallet },
    every: "once",
    run: () => recoverInterrupted(stores, activeSince(), now()),
  })
}

/**
 * End what an earlier tab left before submit: every operation, and the session's withdrawals.
 * One tab runs the wallet and this one starts nothing before `activeSince`, when it became the
 * active tab, so a record that started by then and holds no hash can never be sent. A flow saves
 * its hash on its operation and its own record in one write, so the two never disagree. The
 * operations a record still names outlive retention: {@link namedOperations}. Every one does while
 * those records fail to read.
 */
export async function recoverInterrupted(
  stores: Stores,
  activeSince: number,
  now: number,
): Promise<void> {
  const { withdrawals, operations } = stores
  // A store that did not open is not empty, so nothing is failed until a later boot reads it.
  if (
    !(await bestEffort(
      "unknown",
      withdrawals.ready.then(() => true),
    ))
  )
    return
  const named = await bestEffort("unknown", namedOperations(stores))
  // Records that did not read may name any operation, so every one past retention stays.
  const held = named ? (operationId: string) => named.has(operationId) : () => true
  await Promise.all([
    bestEffort("storage.unavailable", operations.sweep(activeSince, now, held)),
    bestEffort("storage.unavailable", withdrawals.failInterrupted(now, now - activeSince)),
  ])
}

/**
 * The operations a record still needs past retention. A backup move reads its send's fate by its
 * hash until a checkpoint holds it. A split or the pay details whose publish failed are published
 * again by their Task, which finds the failure by that operation.
 */
async function namedOperations({
  operations,
  backupRotations,
  splits,
  payDetails,
}: Stores): Promise<Set<string>> {
  const [records, rotations, splitRecords, details] = await Promise.all([
    loadRecords(operations.view),
    backupRotations ? loadRecords(backupRotations.view) : [],
    splits ? loadRecords(splits.view) : [],
    payDetails ? loadRecords(payDetails.view) : [],
  ])
  const failed = new Set(records.filter((r) => r.state === "failed").map((r) => r.operationId))
  const unpublished = [...splitRecords, ...details].flatMap(({ operationId }) =>
    operationId && failed.has(operationId) ? [operationId] : [],
  )
  return new Set([...rotations.flatMap(sendOperations), ...unpublished])
}
