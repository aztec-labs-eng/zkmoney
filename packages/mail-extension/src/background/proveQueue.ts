/**
 * The queue's keeper: it holds the pen and it supervises.
 *
 * Proving happens in an offscreen document, which outlives both the page that asked for a proof and
 * this worker. What the document cannot do is remember anything — it has no `chrome.storage` — so
 * every report it sends is written here, and a worker killed between two reports loses nothing.
 *
 * Nothing here waits on a proof. A `take` is answered in milliseconds and each later report is its
 * own event, which is what makes this safe under MV3: a worker holding a response channel open for
 * three minutes is the failure that drove proving out of the worker in the first place.
 */

import { emit, errorText } from "./messages"
import { ensureProvingDocument } from "../prove/offscreen/client"
import {
  isProveMessage,
  PROVE_CHANNEL,
  type ProbeResult,
  type QueuedWork,
  type QueueReport,
} from "../prove/offscreen/protocol"
import {
  dropBody,
  enqueueJob,
  patchJob,
  pruneResults,
  readBody,
  readJob,
  readJobs,
  writeEnv,
  writeResult,
  type ProofJob,
  type StoredProof,
} from "../prove/queue/store"
import { signedBodyFor } from "./prove"

export const PROVE_ALARM = "prove.resume"

/** A leaf takes ~50s and the document beats every 20s, so this much silence means it is gone. */
const STALL_MS = 90_000

/** Runs before a job is called dead. A document Chrome closed mid-proof is worth picking back up. */
const MAX_ATTEMPTS = 3

/** Start proving a message, or reattach to the run that is already under way. */
export async function enqueueProof(id: string): Promise<ProofJob> {
  const existing = await readJob(id)
  if (existing && existing.status !== "failed") {
    // Already queued, running or proved. Pressing Prove again is a reader checking, not a second job.
    if (existing.status !== "done") await wake()
    return existing
  }

  const signed = await signedBodyFor(id)
  const job = await enqueueJob(
    {
      id,
      status: "queued",
      bytes: signed.bytes,
      bodyHash: signed.bodyHash,
      done: 0,
      total: 0,
      note: "queued",
      attempts: 0,
      enqueuedAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      beatAt: 0,
      error: null,
      resultBytes: 0,
    },
    signed.base64,
  )
  await wake()
  return job
}

/** Drops a job that has not started. A running proof is left to finish; stopping it saves nothing. */
export async function cancelProof(id: string): Promise<ProofJob | null> {
  const job = await readJob(id)
  if (!job || job.status !== "queued") return job
  await dropBody(id)
  return patchJob(id, { status: "failed", error: "cancelled", finishedAt: Date.now() })
}

export async function provingQueue(): Promise<ProofJob[]> {
  return readJobs()
}

/**
 * The watchdog, on the alarm and at every worker start.
 *
 * The document is not respawned by anything Chrome does — an offscreen document registers no lazy
 * listeners — so if it went away mid-proof, this is what notices and opens a new one.
 */
export async function resumeProving(): Promise<void> {
  const jobs = await readJobs()
  const waiting = jobs.filter(
    (job) =>
      job.status === "queued" || (job.status === "running" && Date.now() - job.beatAt > STALL_MS),
  )
  if (waiting.length === 0) {
    if (!jobs.some((job) => job.status === "running")) await chrome.alarms.clear(PROVE_ALARM)
    return
  }
  await wake()
}

async function wake(): Promise<void> {
  await chrome.alarms.create(PROVE_ALARM, { periodInMinutes: 1 })
  await ensureProvingDocument()
  // Nobody is listening if the document is still booting; it asks for work when it is.
  await chrome.runtime.sendMessage({ channel: PROVE_CHANNEL, kind: "pump" }).catch(() => undefined)
}

/**
 * What the proving document says, written down.
 *
 * Registered at top level by the worker's entry, because a listener added after the first tick
 * misses the message that woke the worker.
 */
export function serveProvingQueue(): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isProveMessage(message) || !QUEUE_KINDS.has(message.kind)) return false
    void handle(message as QueueReport)
      .then(sendResponse)
      .catch((error: unknown) => sendResponse({ error: errorText(error) }))
    return true
  })
}

const QUEUE_KINDS = new Set(["take", "started", "beat", "done", "failed", "env"])

async function handle(report: QueueReport): Promise<unknown> {
  switch (report.kind) {
    case "take":
      return takeNext()
    case "started":
      await patchJob(report.id, { total: report.total, beatAt: Date.now(), note: "proving" })
      return { ok: true }
    case "beat":
      await patchJob(report.id, {
        done: report.done,
        total: report.total || undefined,
        note: report.note,
        beatAt: Date.now(),
      })
      return { ok: true }
    case "done":
      return finish(report.id, report.proof as StoredProof)
    case "failed":
      await patchJob(report.id, {
        status: "failed",
        error: report.error,
        finishedAt: Date.now(),
        beatAt: Date.now(),
      })
      await dropBody(report.id)
      return { ok: true }
    case "env":
      await writeEnv(report.env as ProbeResult)
      return { ok: true }
  }
}

/**
 * The next job, marked as started.
 *
 * A `running` record here is always stale: the one document there can be has just asked for work, so
 * whatever was proving that job is gone. It is handed back rather than failed, up to `MAX_ATTEMPTS`.
 */
async function takeNext(): Promise<QueuedWork | null> {
  for (const job of await readJobs()) {
    if (job.status !== "queued" && job.status !== "running") continue
    if (job.attempts >= MAX_ATTEMPTS) {
      await patchJob(job.id, {
        status: "failed",
        error: "the proving document did not survive the run",
        finishedAt: Date.now(),
      })
      continue
    }
    const body = await readBody(job.id)
    if (body === null) {
      await patchJob(job.id, {
        status: "failed",
        error: "the signed bytes are no longer stored",
        finishedAt: Date.now(),
      })
      continue
    }
    await patchJob(job.id, {
      status: "running",
      attempts: job.attempts + 1,
      startedAt: job.startedAt ?? Date.now(),
      beatAt: Date.now(),
      error: null,
    })
    return { id: job.id, bodyBase64: body, bytes: job.bytes }
  }
  return null
}

async function finish(id: string, proof: StoredProof): Promise<unknown> {
  const resultBytes = await writeResult(proof)
  await patchJob(id, {
    status: "done",
    done: proof.leaves.length,
    total: proof.leaves.length,
    note: `${(proof.totalMs / 1000).toFixed(1)}s`,
    finishedAt: Date.now(),
    beatAt: Date.now(),
    resultBytes,
    error: null,
  })
  await dropBody(id)
  await pruneResults()
  emit({ type: "PROVE_DONE", id })
  return { ok: true, resultBytes }
}
