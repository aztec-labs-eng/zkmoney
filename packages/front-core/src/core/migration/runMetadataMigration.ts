import type { MetadataMigrationController } from "./MetadataMigrationController"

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
  let start = !observeOnly
  while (!options.signal.aborted) {
    const record = await controller.advance(start, options.signal, {
      observeOnly,
      ...(start && options.onPrepared ? { onPrepared: options.onPrepared } : {}),
    })
    start = false
    await options.onProgress?.()
    if (observeOnly && record?.phase !== "arriving") return record
    if (options.untilArriving && record?.phase === "arriving") return record
    if (
      !record ||
      record.phase === "done" ||
      record.phase === "needsAttention" ||
      record.phase === "needsApproval"
    )
      return record
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        options.signal.removeEventListener("abort", finish)
        resolve()
      }
      const timer = setTimeout(finish, options.pollMs ?? 5_000)
      options.signal.addEventListener("abort", finish, { once: true })
      if (options.signal.aborted) finish()
    })
  }
  return controller.getSnapshot()
}
