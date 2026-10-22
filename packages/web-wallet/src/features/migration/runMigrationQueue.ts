import {
  runMetadataMigration,
  type MetadataMigrationController,
  type MetadataMigrationSummary,
  type MetadataMigrationRecord,
} from "@obsidion/front-core"

export interface MigrationQueueJob {
  controller: MetadataMigrationController
  summary?: MetadataMigrationSummary
  onProgress?(): Promise<void>
}

/** Approve every source before publishing any source. Execution follows the registration source. */
export async function runMigrationQueue<T extends MigrationQueueJob>(
  jobs: T[],
  options: {
    signal: AbortSignal
    onActive(job: T): () => void
    onRecord?(job: T, record: MetadataMigrationRecord | null): void
    onPrepared(): void
    onArriving(job: T): void
  },
) {
  for (const job of jobs) {
    const unsubscribe = options.onActive(job)
    try {
      const record = await runMetadataMigration(job.controller, {
        signal: options.signal,
        prepareOnly: true,
        summary: job.summary,
        onProgress: job.onProgress,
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
  options.signal.throwIfAborted()
  options.onPrepared()
  for (const job of jobs) {
    const unsubscribe = options.onActive(job)
    try {
      const record = await runMetadataMigration(job.controller, {
        signal: options.signal,
        retry: true,
        prompts: false,
        untilArriving: true,
        onProgress: job.onProgress,
      })
      options.onRecord?.(job, record)
      if (
        !record ||
        (record.phase !== "arriving" && record.phase !== "done") ||
        options.signal.aborted
      )
        return false
      options.onArriving(job)
    } finally {
      unsubscribe()
    }
  }
  return true
}
