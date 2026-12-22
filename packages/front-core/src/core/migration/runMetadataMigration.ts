import type { Pace } from "@obsidion/core/cadence"
import { clockPasses } from "../../engine/store/clock"
import type { ReadonlyStore } from "../../engine/store/store"
import type { MetadataMigrationController } from "./MetadataMigrationController"
import {
  restartable,
  type MetadataMigrationRecord,
  type MetadataMigrationSummary,
} from "./metadataMigrationFlow"

const RETRIES = 5

export function retryableStop(record: MetadataMigrationRecord | null): boolean {
  return record?.phase === "needsAttention" && !record.stale && !record.halt && !record.refused
}

export function hardHalt(record: MetadataMigrationRecord | null): boolean {
  return !!record?.halt && (record.halt !== "account" || !restartable(record))
}

export async function runMetadataMigration(
  controller: MetadataMigrationController,
  options: {
    signal: AbortSignal
    page: { pace: Pick<Pace, "wait">; now: () => number; seconds: ReadonlyStore<number> }
    pollMs?: number
    observeOnly?: boolean
    promptless?: boolean
    exclusive?: <T>(step: (operationId?: string) => Promise<T>) => Promise<T>
    until?: (record: MetadataMigrationRecord) => boolean
    onPrepared?: () => void
    prepareOnly?: boolean
    approvalsOnly?: boolean
    prompts?: boolean
    untilArriving?: boolean
    retry?: boolean
    summary?: MetadataMigrationSummary
    beforeApproval?: (approved: number, total: number) => Promise<void>
  },
) {
  const observeOnly = options.observeOnly ?? false
  const promptless = !observeOnly && (options.promptless ?? false)
  const pollMs = options.pollMs ?? 5_000
  const retries = observeOnly || promptless || options.retry ? RETRIES : 0
  let start = !observeOnly && !promptless
  let prepared = false
  let failures = 0
  while (!options.signal.aborted) {
    const record = await controller.advance(start, options.signal, {
      observeOnly,
      promptless,
      prepareOnly: options.prepareOnly,
      approvalsOnly: options.approvalsOnly,
      exclusive: options.exclusive,
      ...(start
        ? {
            ...(failures ? { prompts: false } : {}),
            ...(options.prompts === undefined ? {} : { prompts: options.prompts }),
            onPrepared: () => {
              prepared = true
              options.onPrepared?.()
            },
            summary: options.summary,
            beforeApproval: options.beforeApproval,
          }
        : {}),
    })
    const retry = retryableStop(record) && failures < retries
    if ((options.prepareOnly || options.approvalsOnly) && !retry) return record
    failures = retry ? failures + 1 : 0
    start = start && retry && !prepared
    if (!retry) {
      if (observeOnly && record?.phase !== "arriving" && record?.phase !== "waiting") return record
      if (options.untilArriving && record?.phase === "arriving") return record
      if (record && options.until?.(record)) return record
      if (
        !record ||
        record.phase === "done" ||
        record.phase === "needsAttention" ||
        record.phase === "needsApproval"
      )
        return record
    }
    const { page } = options
    if (retry)
      await clockPasses(page.seconds, page.now() + pollMs * 2 ** (failures - 1), options.signal)
    // eslint-disable-next-line local/timer-in-view -- ZKM-1625
    else await page.pace.wait(pollMs, options.signal)
  }
  return controller.getSnapshot()
}
