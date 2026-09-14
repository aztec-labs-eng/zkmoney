/**
 * The queue's keeper: it holds the pen and it supervises.
 *
 * Proving happens in an offscreen document, which outlives both the page that asked for a proof and
 * this worker. What the document cannot do is remember anything — it has no `chrome.storage` — so
 * every report it sends is written here, and a worker killed between two reports loses nothing.
 *
 * Nothing here waits on a proof. A `take` is answered in milliseconds and each later report is its
 * own event, which is what makes this safe under MV3: a single request that runs past five minutes
 * is killed with whatever it was carrying.
 */

import {
  isVerifiedSender,
  parseCanonicalization,
  split,
  verifyMessage,
  type DkimVerification,
} from "@obsidion/mail-core"

import { emit, errorText, type SignedBody } from "./messages"
import { totalOf } from "../invoice/total"
import { readProverConfig } from "../prove/index"
import { cancelInvoiceRemotely } from "../prove/remote"
import type { ProverConfig, ProverVia } from "../prove/prover"
import { triageProvability } from "../prove/provability"
import { pdfEnvelope, pdfPayload } from "../prove/tree/payload"
import { ensureProvingDocument } from "../prove/offscreen/client"
import {
  decodeBody,
  isProveMessage,
  PROVE_CHANNEL,
  STAGES,
  type ProbeResult,
  type QueuedWork,
  type QueueReport,
} from "../prove/offscreen/protocol"
import {
  dropBody,
  needsProofRefresh,
  PDF_PROOF_REVISION,
  enqueueJob,
  patchJob,
  pruneResults,
  readBody,
  readHeaders,
  readResult,
  readJob,
  readJobs,
  writeEnv,
  writeResult,
  type ProofJob,
  type StoredProof,
} from "../prove/queue/store"
import { signedBodyFor, signedBodyOf } from "./prove"

export const PROVE_ALARM = "prove.resume"

/** A leaf takes ~50s and the document beats every 20s, so this much silence means it is gone. */
const STALL_MS = 90_000

/** Runs before a job is called dead. A document Chrome closed mid-proof is worth picking back up. */
const MAX_ATTEMPTS = 3

/**
 * Jobs a read will let stand at once.
 *
 * A proof is minutes of every core, and a mailbox holds hundreds of messages. The limit is on what
 * is OUTSTANDING rather than on what a read found, so later invoices queue themselves as these
 * finish. Nothing already queued is evicted to make room: the work is minutes long and throwing an
 * almost-finished proof away for a newer one spends them for nothing.
 *
 * A press of Prove is not held to this. That is a reader asking for one invoice, not a mailbox
 * queueing itself.
 */
const AUTO_QUEUE_LIMIT = 3

/** A remote prover is used only when the reader explicitly configures one. */
async function chooseProver(): Promise<{ config: ProverConfig; via: ProverVia }> {
  const configured = await readProverConfig()
  return configured
    ? { config: configured, via: "configured" }
    : { config: { where: "local" }, via: "default" }
}

/** Start proving a message, or reattach to the run that is already under way. */
export function enqueueProof(id: string, again = false): Promise<ProofJob> {
  // Two open pay pages can discover the same stale result together.
  return serialize(async () => {
    const existing = await readJob(id)
    if (
      existing?.status === "queued" ||
      (existing && !again && existing.status !== "failed" && !(await staleProof(existing)))
    ) {
      if (existing.status !== "done") {
        const base64 = await readBody(id)
        if (base64 === null) throw new Error("the signed bytes are no longer stored")
        assertPdfEnvelope({ base64, headers: await readHeaders(id) })
        await wake()
      }
      return existing
    }

    const signed = await signedBodyFor(id)
    assertPdfEnvelope(signed)
    if (existing?.status === "running") await stopRun(id)
    return start(signed)
  })
}

/**
 * Ends the document's run of a message that is about to be proved afresh, as when the reader moves
 * it to the service mid-proof. The document is asked first, so a run of some other message is left
 * alone and a record that outlived its document costs nothing.
 */
export async function stopRun(id: string): Promise<boolean> {
  const reply = (await chrome.runtime
    .sendMessage({ channel: PROVE_CHANNEL, kind: "stop", id })
    .catch(() => undefined)) as { held?: boolean } | undefined
  if (!reply?.held) return false
  await chrome.offscreen.closeDocument().catch(() => undefined)
  return true
}

/** A cached PDF result must use the current proof revision, including previous partial failures. */
async function staleProof(job: ProofJob): Promise<boolean> {
  if (job.status !== "done") return false
  const proof = await readResult(job.id)
  return needsProofRefresh(job, proof)
}

/**
 * An invoice the extension has just read, queued before anybody presses anything.
 *
 * Only what a payer could act on: a signature that verified and aligned, and a total the classifier
 * read out of the bytes it covers. Anything else is ordinary mail, and proving it would spend
 * minutes of a machine on a newsletter. The caller has already verified and read, so it passes the
 * answers in rather than having them found twice.
 */
export async function queueReadInvoice(
  id: string,
  verification: DkimVerification,
  payable: boolean,
  headers: string,
): Promise<ProofJob | null> {
  if (!payable || !isVerifiedSender(verification) || !verification.signedBody) return null
  return admit(id, () => signedBodyOf(id, verification, headers))
}

/** The scan's own path, which holds delivered bytes rather than a verdict, so it reads them here. */
export async function queueScannedInvoice(id: string, raw: Uint8Array): Promise<ProofJob | null> {
  if (await readJob(id)) return null
  const verification = await verifyMessage(raw, { allowExpired: true })
  if (!isVerifiedSender(verification) || !verification.signedBody) return null
  const message = split(raw)
  if (!message) return null
  const total = await totalOf(message.headers, verification.signedBody)
  // The read path is triaged in `verdict.ts`; this path holds the bytes and asks the same question.
  const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
  const provability = await triageProvability({
    aligned: true,
    headers: message.headers,
    signedBody: verification.signedBody,
    canonicalization:
      parseCanonicalization(winner?.tags?.canonicalization ?? null)?.body ?? "simple",
    signingKey: verification.preimage?.publicKey ?? null,
    signedHeader: verification.preimage?.header,
  })
  if (provability.level === "none") return null
  return queueReadInvoice(id, verification, total !== null, message.headers)
}

/**
 * A place in the queue, if the cap leaves one.
 *
 * Serialized, because a scan fetches its batch in parallel and four reads that each checked the cap
 * before any of them had taken a place would let the whole batch through.
 */
function admit(id: string, signed: () => SignedBody): Promise<ProofJob | null> {
  return serialize(async () => {
    if (await readJob(id)) return null
    const outstanding = (await readJobs()).filter(
      (job) => job.status === "queued" || job.status === "running",
    )
    if (outstanding.length >= AUTO_QUEUE_LIMIT) return null
    const body = signed()
    try {
      assertPdfEnvelope(body)
    } catch {
      // A read or scan is allowed to show the invoice without starting an impossible proof.
      return null
    }
    return start(body)
  })
}

/** Check the same canonical bytes the prover receives, including callers that bypass triage. */
function assertPdfEnvelope(signed: Pick<SignedBody, "base64" | "headers">): void {
  const body = decodeBody(signed.base64)
  const payload = pdfPayload(signed.headers, body)
  if (payload) pdfEnvelope(body, payload)
}

let admitting: Promise<unknown> = Promise.resolve()

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = admitting.then(work, work)
  admitting = next.catch(() => undefined)
  return next
}

async function start(signed: SignedBody): Promise<ProofJob> {
  const job = await enqueueJob(
    {
      id: signed.id,
      pdfRevision: PDF_PROOF_REVISION,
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
    signed.headers,
  )
  await wake()
  return job
}

/** Drops a job that has not started. A running proof is left to finish; stopping it saves nothing. */
/**
 * Ends a job the reader gave up on. A queued job is failed where it waits; a running one has its
 * document closed and, on the service, its job cancelled. A tree the service was already proving
 * runs to its end there and is dropped.
 */
export function cancelProof(id: string): Promise<ProofJob | null> {
  return serialize(async () => {
    const job = await readJob(id)
    if (!job || (job.status !== "queued" && job.status !== "running")) return job
    if (job.status === "running") {
      await stopRun(id)
      if (job.remote) await cancelRemote(job.remote)
    }
    await dropBody(id)
    const cancelled = await patchJob(id, {
      status: "failed",
      error: "cancelled",
      finishedAt: Date.now(),
      beatAt: Date.now(),
    })
    // The document went with the run; whatever waited behind it needs another.
    if ((await readJobs()).some((other) => other.status === "queued")) await wake()
    return cancelled
  })
}

/** Best effort: a service that cannot be reached keeps a job it will time out by itself. */
async function cancelRemote(remote: { id: string; baseUrl: string }): Promise<void> {
  const config = await readProverConfig()
  const authToken = config?.baseUrl === remote.baseUrl ? config.authToken : undefined
  await cancelInvoiceRemotely(
    { baseUrl: remote.baseUrl, ...(authToken ? { authToken } : {}) },
    remote.id,
  ).catch(() => undefined)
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

const QUEUE_KINDS = new Set([
  "take",
  "started",
  "beat",
  "done",
  "failed",
  "rerouted",
  "remote",
  "env",
])

async function handle(report: QueueReport): Promise<unknown> {
  switch (report.kind) {
    case "take":
      return takeNext()
    case "started":
      await patchJob(report.id, { total: report.total, beatAt: Date.now(), note: STAGES.starting })
      return { ok: true }
    case "beat":
      await patchJob(report.id, {
        done: report.done,
        total: report.total || undefined,
        note: report.stage,
        beatAt: Date.now(),
      })
      return { ok: true }
    case "done":
      if (await cancelled(report.id)) return { ok: true }
      return finish(report.id, report.proof as StoredProof)
    case "failed":
      if (await cancelled(report.id)) return { ok: true }
      await patchJob(report.id, {
        status: "failed",
        error: report.error,
        finishedAt: Date.now(),
        beatAt: Date.now(),
      })
      await dropBody(report.id)
      return { ok: true }
    case "rerouted":
      await patchJob(report.id, {
        where: "local",
        via: "fallback",
        fallbackReason: report.reason,
        total: 0,
        beatAt: Date.now(),
      })
      return { ok: true }
    case "remote":
      await patchJob(report.id, { remote: { id: report.remoteId, baseUrl: report.baseUrl } })
      return { ok: true }
    case "env":
      await writeEnv(report.env as ProbeResult)
      return { ok: true }
  }
}

/** A document closed mid-run can still land its last word; a cancelled job keeps its own. */
async function cancelled(id: string): Promise<boolean> {
  const job = await readJob(id)
  return job?.status === "failed" && job.error === "cancelled"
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
    // Read per job, so changing the setting takes effect without replacing the document.
    const { config: prover, via } = await chooseProver()
    await patchJob(job.id, {
      status: "running",
      attempts: job.attempts + 1,
      startedAt: job.startedAt ?? Date.now(),
      beatAt: Date.now(),
      error: null,
      where: prover.where,
      via,
      fallbackReason: undefined,
    })
    return {
      id: job.id,
      bodyBase64: body,
      headers: await readHeaders(job.id),
      bytes: job.bytes,
      bodyHash: job.bodyHash,
      prover,
      via,
    }
  }
  return null
}

async function finish(id: string, proof: StoredProof): Promise<unknown> {
  const resultBytes = await writeResult(proof)
  await patchJob(id, {
    status: "done",
    done: proof.leaves.length,
    total: proof.leaves.length,
    note: "proved",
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
