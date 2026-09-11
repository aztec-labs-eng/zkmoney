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
import { SERVICE_ORIGIN } from "../pay/service"
import { discoverProver, type ChosenProver } from "../prove/discover"
import { DEFAULT_PROVER_ORIGIN, DEFAULT_PROVER_TOKEN, readProverConfig } from "../prove/index"
import { triageProvability } from "../prove/provability"
import { ensureProvingDocument } from "../prove/offscreen/client"
import {
  isProveMessage,
  PROVE_CHANNEL,
  STAGES,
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

/** A probe's answer is good for this long. The setting itself is read fresh for every job. */
const DISCOVERY_TTL_MS = 60_000

let found: { at: number; chosen: ChosenProver } | null = null

/**
 * The prover the next job goes to: the setting when there is one, else the last probe if it is
 * recent, else a probe now. Started at wake-up and on every enqueue so the answer is usually
 * already in hand when the document asks for work.
 */
async function chooseProver(): Promise<ChosenProver> {
  const configured = await readProverConfig()
  if (configured) return { config: configured, via: "configured" }
  if (found && Date.now() - found.at < DISCOVERY_TTL_MS) return found.chosen
  const chosen = await discoverProver({
    scannerOrigin: SERVICE_ORIGIN,
    defaultOrigin: DEFAULT_PROVER_ORIGIN,
    token: DEFAULT_PROVER_TOKEN,
  })
  found = { at: Date.now(), chosen }
  return chosen
}

/** Start proving a message, or reattach to the run that is already under way. */
export async function enqueueProof(id: string, again = false): Promise<ProofJob> {
  const existing = await readJob(id)
  // `again` is a reader asking for a fresh run, as after moving proving to the service.
  if (existing && !again && existing.status !== "failed" && !(await staleProof(existing))) {
    // Already queued, running or proved. Pressing Prove again is a reader checking, not a second job.
    if (existing.status !== "done") await wake()
    return existing
  }

  if (existing?.status === "running") await stopRun(id)
  return start(await signedBodyFor(id))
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

/** A proof made before the attachment lanes ran says nothing about a PDF: it is proved again. */
async function staleProof(job: ProofJob): Promise<boolean> {
  if (job.status !== "done") return false
  const proof = await readResult(job.id)
  return proof !== null && proof.attachment === undefined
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
    return start(signed())
  })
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
  void chooseProver().catch(() => undefined)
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
  void chooseProver().catch(() => undefined)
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

const QUEUE_KINDS = new Set(["take", "started", "beat", "done", "failed", "rerouted", "env"])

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
    case "rerouted":
      await patchJob(report.id, {
        where: "local",
        via: "fallback",
        fallbackReason: report.reason,
        total: 0,
        beatAt: Date.now(),
      })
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
    // Chosen per job, not per document: a setting changed or a prover started while the queue runs
    // takes effect on the next job rather than the next document.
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
