import type {
  runMetadataMigration,
  MetadataMigrationController,
  MetadataMigrationSummary,
  MetadataMigrationRecord,
} from "@obsidion/front-core/headless"

export interface MigrationQueueJob {
  controller: MetadataMigrationController
  summary?: MetadataMigrationSummary
}

export function upgradeApprovals(
  runs: readonly { record?: MetadataMigrationRecord | null; summary?: MetadataMigrationSummary }[],
): { approved: number; total: number } | undefined {
  let approved = 0
  let total = 0
  for (const { record, summary } of runs) {
    approved += record?.approvals?.approved ?? 0
    total += record?.approvals?.total ?? summary?.approvals ?? record?.summary?.approvals ?? 0
  }
  return total > 0 ? { approved, total } : undefined
}

type RunPage = Parameters<typeof runMetadataMigration>[1]["page"]

export type MigrationQueueSend = <T>(step: (operationId?: string) => Promise<T>) => Promise<T>

export async function runMigrationQueue<T extends MigrationQueueJob>(
  jobs: T[],
  options: {
    signal: AbortSignal
    runMetadata: typeof runMetadataMigration
    page: RunPage
    onActive(job: T): () => void
    onRecord?(job: T, record: MetadataMigrationRecord | null): void
    onPrepared(): void
    onArriving(job: T): void
    prepare?: <R>(pass: () => Promise<R>) => Promise<R>
    exclusive?: MigrationQueueSend
    pollMs?: number
    beforeApproval?: (approved: number, total: number) => Promise<void>
  },
) {
  const prepare = options.prepare ?? ((pass) => pass())
  if (!(await prepare(() => prepareMigrationQueue(jobs, options)))) return false
  options.signal.throwIfAborted()
  options.onPrepared()
  return sendMigrationQueue(jobs, options)
}

async function prepareMigrationQueue<T extends MigrationQueueJob>(
  jobs: T[],
  options: {
    signal: AbortSignal
    runMetadata: typeof runMetadataMigration
    page: RunPage
    onActive(job: T): () => void
    onRecord?(job: T, record: MetadataMigrationRecord | null): void
    beforeApproval?: (approved: number, total: number) => Promise<void>
  },
): Promise<boolean> {
  for (const approvalsOnly of [true, false]) {
    for (const job of jobs) {
      const unsubscribe = options.onActive(job)
      try {
        const record = await options.runMetadata(job.controller, {
          signal: options.signal,
          page: options.page,
          prepareOnly: true,
          approvalsOnly,
          summary: job.summary,
          beforeApproval: options.beforeApproval,
        })
        options.onRecord?.(job, record)
        if (
          !record ||
          record.phase === "needsAttention" ||
          record.phase === "needsApproval" ||
          options.signal.aborted
        )
          return false
      } finally {
        unsubscribe()
      }
    }
  }
  return true
}

async function sendMigrationQueue<T extends MigrationQueueJob>(
  jobs: T[],
  options: {
    signal: AbortSignal
    runMetadata: typeof runMetadataMigration
    page: RunPage
    onActive(job: T): () => void
    onRecord?(job: T, record: MetadataMigrationRecord | null): void
    onArriving(job: T): void
    exclusive?: MigrationQueueSend
    pollMs?: number
  },
): Promise<boolean> {
  for (const job of jobs) {
    const unsubscribe = options.onActive(job)
    try {
      const record = await options.runMetadata(job.controller, {
        signal: options.signal,
        page: options.page,
        retry: true,
        prompts: false,
        untilArriving: true,
        exclusive: options.exclusive,
        pollMs: options.pollMs,
      })
      options.onRecord?.(job, record)
      if (
        !record ||
        (record.phase !== "arriving" && record.phase !== "done") ||
        options.signal.aborted
      )
        return false
      if (record.phase === "arriving") options.onArriving(job)
    } finally {
      unsubscribe()
    }
  }
  return true
}
