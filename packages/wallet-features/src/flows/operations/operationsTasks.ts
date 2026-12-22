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

export interface OperationsWork {
  provingMarks: Task
  settle: Task
  interruptedSweep: Task
}

export interface OperationsPage {
  prover: Pick<Prover, "progress">
  activeSince: ReadonlyStore<number>
  now: () => number
}

interface Stores {
  withdrawals: Withdrawals
  operations: Operations
  backupRotations: Pick<BackupRotations, "view"> | null
  splits: Pick<Splits, "view"> | null
  payDetails: Pick<PayDetailsStore, "view"> | null
}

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

export async function recoverInterrupted(
  stores: Stores,
  activeSince: number,
  now: number,
): Promise<void> {
  const { withdrawals, operations } = stores
  if (
    !(await bestEffort(
      "unknown",
      withdrawals.ready.then(() => true),
    ))
  )
    return
  const named = await bestEffort("unknown", namedOperations(stores))
  const held = named ? (operationId: string) => named.has(operationId) : () => true
  await Promise.all([
    bestEffort("storage.unavailable", operations.sweep(activeSince, now, held)),
    bestEffort("storage.unavailable", withdrawals.failInterrupted(now, now - activeSince)),
  ])
}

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
