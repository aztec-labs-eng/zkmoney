import type { MetadataMigrationController } from "./MetadataMigrationController"
import type { MetadataMigrationRecord } from "./metadataMigrationFlow"

/** Failed passes in a row the run tries again, with growing waits, before it stops for the user. */
const RETRIES = 5

/** A stop past the user's own approvals that a retry may clear, with no prompt. */
function retryable(record: MetadataMigrationRecord | null, prepared: boolean): boolean {
  return record?.phase === "needsAttention" && prepared && !record.stale && !record.halt
}

/** Continue an explicitly authorized migration; release storage locks between observations. */
export async function runMetadataMigration(
  controller: MetadataMigrationController,
  options: {
    signal: AbortSignal
    pollMs?: number
    onProgress?: () => Promise<void>
    /**
     * A run the user did not start, such as the boot's: it follows an arriving run to the end and
     * stops once the run needs the user, never signing or sending.
     */
    observeOnly?: boolean
    /** Fires once the user's start has approved and proven everything: the rest needs no prompt. */
    onPrepared?: () => void
    /** Return once every batch is sent: what is left needs no tab. */
    untilArriving?: boolean
  },
) {
  const observeOnly = options.observeOnly ?? false
  const pollMs = options.pollMs ?? 5_000
  let start = !observeOnly
  let failures = 0
  while (!options.signal.aborted) {
    // Only a start prompts, and only until it is prepared.
    let prepared = !start
    const record = await controller.advance(start, options.signal, {
      observeOnly,
      ...(start
        ? {
            onPrepared: () => {
              prepared = true
              options.onPrepared?.()
            },
          }
        : {}),
    })
    start = false
    await options.onProgress?.()
    const retry = retryable(record, prepared) && failures < RETRIES
    failures = retry ? failures + 1 : 0
    if (!retry) {
      if (observeOnly && record?.phase !== "arriving") return record
      if (options.untilArriving && record?.phase === "arriving") return record
      if (
        !record ||
        record.phase === "done" ||
        record.phase === "needsAttention" ||
        record.phase === "needsApproval"
      )
        return record
    }
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        options.signal.removeEventListener("abort", finish)
        resolve()
      }
      const timer = setTimeout(finish, retry ? pollMs * 2 ** (failures - 1) : pollMs)
      options.signal.addEventListener("abort", finish, { once: true })
      if (options.signal.aborted) finish()
    })
  }
  return controller.getSnapshot()
}
