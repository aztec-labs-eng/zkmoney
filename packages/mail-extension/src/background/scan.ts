/**
 * The scan pump: ask the open Gmail tab which messages it is showing, fetch each one's delivered
 * bytes through that tab's own session, hand them to the pipeline, record the result.
 *
 * Written to survive the service worker being killed at any point. Two rules make that work:
 * every unit of work ends with a `chrome.storage` write, and every unit is idempotent, so redoing
 * the last one after a restart costs a refetch and nothing else. Storage writes double as the
 * keep-alive — an extension API call resets the 30s idle timer, which a bare `fetch` does not.
 */

import { getRawMessage, listOpenMessages, type MessageRef } from "../gmail/client"
import { emit, errorText, type ScanProgress, type ScanRecord } from "./messages"
import { processors, type RawMessage } from "./pipeline"
import { queueScannedInvoice } from "./proveQueue"
import { appendRecords, clearRecords, readJob, writeJob, type ScanJob } from "./state"

export const RESUME_ALARM = "scan.resume"

/** Messages per storage write. Small enough that the batch finishes inside the 30s idle window. */
const FETCH_BATCH = 4

/** A single event handler is killed at 5 minutes, so hand back to an alarm before then. */
const SLICE_BUDGET_MS = 4 * 60_000

// Guards against two pumps in one worker lifetime. A restart clears it, which is correct: a
// restarted worker has no pump running.
let pumping = false

export async function startScan(): Promise<ScanProgress> {
  await clearRecords()
  const job = await writeJob({
    id: crypto.randomUUID(),
    phase: "listing",
    pending: [],
    discovered: 0,
    processed: 0,
    failed: 0,
    startedAt: Date.now(),
    updatedAt: Date.now(),
  })
  void pump()
  return toProgress(job)
}

export async function scanStatus(): Promise<ScanProgress | null> {
  const job = await readJob()
  return job ? toProgress(job) : null
}

export async function cancelScan(): Promise<ScanProgress | null> {
  const job = await readJob()
  if (!job) return null
  return settle({ ...job, phase: "cancelled" })
}

/** Pick a half-finished job back up, after a worker restart, browser start, or watchdog alarm. */
export async function resume(): Promise<void> {
  const job = await readJob()
  if (job && isActive(job)) await pump()
}

async function pump(): Promise<void> {
  if (pumping) return
  pumping = true
  const deadline = Date.now() + SLICE_BUDGET_MS
  try {
    await chrome.alarms.create(RESUME_ALARM, { periodInMinutes: 1 })
    while (Date.now() < deadline) {
      const job = await readJob()
      if (!job || !isActive(job)) return
      await step(job)
    }
  } catch (error) {
    await fail(errorText(error))
  } finally {
    pumping = false
  }
}

async function step(job: ScanJob): Promise<void> {
  if (job.pending.length > 0) return fetchBatch(job)
  if (job.phase === "listing") return list(job)
  await settle({ ...job, phase: "done" })
}

/** One pass. The session has no mailbox search, so the tab's own view is the whole candidate set. */
async function list(job: ScanJob): Promise<void> {
  const messages = await listOpenMessages()
  await advance({
    ...job,
    pending: messages,
    discovered: messages.length,
    phase: "fetching",
  })
}

async function fetchBatch(job: ScanJob): Promise<void> {
  const batch = job.pending.slice(0, FETCH_BATCH)
  const records = await Promise.all(batch.map(fetchOne))
  await appendRecords(records)

  const failed = records.filter((record) => record.error).length
  await advance({
    ...job,
    pending: job.pending.slice(batch.length),
    processed: job.processed + records.length - failed,
    failed: job.failed + failed,
  })
  for (const record of records) emit({ type: "SCAN_RECORD", record })
}

async function fetchOne(ref: MessageRef): Promise<ScanRecord> {
  try {
    const bytes = await getRawMessage(ref.id)
    const message: RawMessage = { ...ref, bytes }
    const outputs: ScanRecord["outputs"] = []
    for (const processor of processors) {
      outputs.push({ processor: processor.name, value: await processor.process(message) })
    }
    // A scan reads messages nobody has opened, so it queues on the same rule the card does. Held to
    // three outstanding jobs, so a mailbox cannot queue itself.
    await queueScannedInvoice(ref.id, bytes)
    return { id: ref.id, threadId: ref.threadId, sizeBytes: bytes.length, outputs }
  } catch (error) {
    // The delivered bytes are the only provable source, so a message whose bytes did not arrive is
    // recorded as a failure. Nothing is read off the rendered page in its place.
    return {
      id: ref.id,
      threadId: ref.threadId,
      sizeBytes: 0,
      outputs: [],
      error: errorText(error),
    }
  }
}

async function advance(job: ScanJob): Promise<void> {
  emit({ type: "SCAN_PROGRESS", progress: toProgress(await writeJob(job)) })
}

async function settle(job: ScanJob): Promise<ScanProgress> {
  await chrome.alarms.clear(RESUME_ALARM)
  const progress = toProgress(await writeJob({ ...job, pending: [] }))
  emit(
    job.phase === "error"
      ? { type: "SCAN_ERROR", progress, error: job.error ?? "scan failed" }
      : { type: "SCAN_DONE", progress },
  )
  return progress
}

async function fail(error: string): Promise<void> {
  const job = await readJob()
  if (!job) {
    emit({ type: "SCAN_ERROR", progress: null, error })
    return
  }
  await settle({ ...job, phase: "error", error })
}

function isActive(job: ScanJob): boolean {
  return job.phase === "listing" || job.phase === "fetching"
}

function toProgress(job: ScanJob): ScanProgress {
  return {
    jobId: job.id,
    phase: job.phase,
    discovered: job.discovered,
    processed: job.processed,
    failed: job.failed,
    remaining: job.pending.length,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    ...(job.error ? { error: job.error } : {}),
  }
}
