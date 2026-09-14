/**
 * The proving document working through the queue.
 *
 * This is where a proof outlives the page that asked for it. An offscreen document is not a tab: it
 * has no visibility to lose, so nothing throttles or freezes it, and Chrome sets no lifetime limit
 * on a document opened for `WORKERS` — measured here, and `lifetime_enforcer_factories.cc` gives
 * every reason but `AUDIO_PLAYBACK` an enforcer that always reports the document active. Closing the
 * pay page does not touch a run.
 *
 * Work is PULLED, never pushed. The document asks for the next job when it is ready for one, so no
 * job is ever handed to a document that has gone. Nothing is held across a proof either: every
 * report is complete on arrival, so a worker that dies between two of them loses nothing. A reply
 * that took a whole tree to arrive would outlive the worker waiting for it.
 *
 * `chrome.storage` is undefined here, so the document holds no pen. It reports; the worker writes.
 */

import { probe, provingPort, type HostOptions } from "../offscreen/host"
import {
  decodeBody,
  isProveMessage,
  PROVE_CHANNEL,
  STAGES,
  type ProveStage,
  type QueuedWork,
  type QueueReport,
} from "../offscreen/protocol"
import { proveInvoice, type InvoiceProgress, type InvoiceProof } from "../pipeline"
import { ProveFailure } from "../prover"
import { proveInvoiceRemotely } from "../remote"
import type { StoredProof } from "./store"

export type LocalProve = (
  body: Uint8Array,
  headers: string,
  onProgress: (progress: InvoiceProgress) => void,
) => Promise<InvoiceProof>

export interface RunOptions extends HostOptions {
  /** Proving in this document. A test stands in for the port. */
  proveLocally?: LocalProve
}

/** Also the keep-alive: a message from here resets the worker's 30s idle timer. */
const BEAT_MS = 20_000

/** The document holds a CRS and a thread pool. Nothing to prove for this long, and it gives them back. */
const IDLE_CLOSE_MS = 5 * 60_000

const SEND_TRIES = 5

let pumping = false
/** The job this document is proving, while it is. */
let current: string | null = null
let lastWorkAt = Date.now()
let idleTimer: ReturnType<typeof setTimeout> | null = null

export function startProvingQueue(options: HostOptions = {}): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isProveMessage(message)) return false
    if (message.kind === "pump") void pump(options)
    // A run has no abort: the worker closes this document once it knows the run is the one here.
    if (message.kind === "stop") sendResponse({ held: current === message.id })
    return false
  })
  void send({ channel: PROVE_CHANNEL, kind: "env", env: probe() })
  void pump(options)
}

/**
 * Retried, because this document is the only place a finished proof exists.
 *
 * A rejection here is a worker between lives, not a refusal: sending again is what starts it.
 */
async function send(message: QueueReport): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await chrome.runtime.sendMessage(message)
    } catch (error) {
      if (attempt >= SEND_TRIES) throw error
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
}

async function pump(options: HostOptions): Promise<void> {
  if (pumping) return
  pumping = true
  try {
    for (;;) {
      const work = (await send({ channel: PROVE_CHANNEL, kind: "take" })) as
        | QueuedWork
        | { error: string }
        | null
      if (!work) break
      if ("error" in work) throw new Error(work.error)
      await run(work, options)
    }
  } catch (error) {
    options.log?.(`the queue stopped: ${text(error)}`)
  } finally {
    pumping = false
  }
  scheduleClose(options)
}

/**
 * One job, wherever it proves. The remote path hands the bytes to `@obsidion/invoice-prover` and
 * polls; the local path runs the pipeline here. Both report the same beats and store the same
 * proof, so nothing downstream knows which ran.
 *
 * A prover the keeper found on its own that does not take the job, whether it did not answer or
 * refused at the door, hands the job to this document, and the reason is recorded beside the
 * proof. A job the prover ran and failed is its verdict and stands. One the reader chose is held
 * to either way: its failure stands, in the prover's words, for the reader to act on.
 */
export async function run(work: QueuedWork, options: RunOptions): Promise<void> {
  const remote = work.prover?.where === "remote" ? work.prover : null
  const body = decodeBody(work.bodyBase64)
  let done = 0
  // The pipeline supplies its complete work count after choosing plain or recursively bound PDF
  // evidence. Applying the legacy leaf budget here would refuse valid folded PDF jobs.
  let total = 0
  let stage: ProveStage = STAGES.starting
  const beat = () => send({ channel: PROVE_CHANNEL, kind: "beat", id: work.id, done, total, stage })
  const onProgress = (progress: InvoiceProgress) => {
    done = progress.done
    total = progress.total
    stage = progress.stage
    void beat()
  }
  const locally = async () => {
    total = 0
    stage = STAGES.starting
    void beat()
    return options.proveLocally
      ? options.proveLocally(body, work.headers, onProgress)
      : proveInvoice(body, work.headers, await provingPort(options), { onProgress })
  }

  current = work.id
  await send({ channel: PROVE_CHANNEL, kind: "started", id: work.id, total })
  const ticking = setInterval(() => void beat(), BEAT_MS)
  let proof: StoredProof
  try {
    let proved: InvoiceProof
    if (remote) {
      try {
        if (!remote.baseUrl) throw new ProveFailure("the remote prover has no baseUrl", false)
        proved = await proveInvoiceRemotely(
          {
            baseUrl: remote.baseUrl,
            ...(remote.authToken ? { authToken: remote.authToken } : {}),
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}),
            onJob: (remoteId: string) =>
              void send({
                channel: PROVE_CHANNEL,
                kind: "remote",
                id: work.id,
                remoteId,
                baseUrl: remote.baseUrl!,
              }),
          },
          { body: work.bodyBase64, headers: work.headers, bodyHash: work.bodyHash },
          onProgress,
        )
      } catch (error) {
        if (work.via === "configured" || !(error instanceof ProveFailure)) throw error
        const notTaken = error.retryable || error.status !== null
        if (!notTaken) throw error
        await send({ channel: PROVE_CHANNEL, kind: "rerouted", id: work.id, reason: error.reason })
        proved = await locally()
      }
    } else {
      proved = await locally()
    }
    proof = { id: work.id, ...proved }
  } catch (error) {
    await send({ channel: PROVE_CHANNEL, kind: "failed", id: work.id, error: text(error) })
    return
  } finally {
    clearInterval(ticking)
    current = null
    lastWorkAt = Date.now()
  }

  // A proof that cannot be handed over is left as it is: storage still calls the job running, and
  // the watchdog runs it again. Reporting a delivery failure as a proving failure would throw away a
  // proof that was made.
  await send({ channel: PROVE_CHANNEL, kind: "done", id: work.id, proof: jsonSafe(proof) })
}

function scheduleClose(options: HostOptions): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => void closeIfIdle(options), IDLE_CLOSE_MS)
}

/** Asks once more before going, so a job enqueued while the timer ran does not wait for an alarm. */
async function closeIfIdle(options: HostOptions): Promise<void> {
  if (pumping) return scheduleClose(options)
  await pump(options)
  if (!pumping && Date.now() - lastWorkAt >= IDLE_CLOSE_MS) window.close()
}

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * The proof as `sendMessage` and `chrome.storage` can carry it: a page claim's field elements are
 * bigints, and on the wire they are hex fields, as the proving service writes them.
 */
export function jsonSafe<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) =>
      typeof v === "bigint" ? `0x${v.toString(16).padStart(64, "0")}` : v,
    ),
  ) as T
}
