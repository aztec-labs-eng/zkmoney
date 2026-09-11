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

import { pdfParts } from "../../invoice/total"
import { planStreams, provePages, proveStream, type AttachmentProof } from "../attachment"
import { probe, proveBody, provingPort, type HostOptions } from "../offscreen/host"
import {
  decodeBody,
  isProveMessage,
  PROVE_CHANNEL,
  STAGES,
  type ProveStage,
  type QueuedWork,
  type QueueReport,
} from "../offscreen/protocol"
import { planLeaves } from "../tree/plan"

/** Also the keep-alive: a message from here resets the worker's 30s idle timer. */
const BEAT_MS = 20_000

/** The document holds a CRS and a thread pool. Nothing to prove for this long, and it gives them back. */
const IDLE_CLOSE_MS = 5 * 60_000

const SEND_TRIES = 5

let pumping = false
let lastWorkAt = Date.now()
let idleTimer: ReturnType<typeof setTimeout> | null = null

export function startProvingQueue(options: HostOptions = {}): void {
  chrome.runtime.onMessage.addListener((message) => {
    if (isProveMessage(message) && message.kind === "pump") void pump(options)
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
      const work = (await send({ channel: PROVE_CHANNEL, kind: "take" })) as QueuedWork | null
      if (!work) break
      await run(work, options)
    }
  } catch (error) {
    options.log?.(`the queue stopped: ${text(error)}`)
  } finally {
    pumping = false
  }
  scheduleClose(options)
}

async function run(work: QueuedWork, options: HostOptions): Promise<void> {
  const body = decodeBody(work.bodyBase64)
  const plan = planLeaves(body)
  const total = plan.chunks.length
  let done = 0
  let stage: ProveStage = STAGES.starting
  const beat = () => send({ channel: PROVE_CHANNEL, kind: "beat", id: work.id, done, total, stage })

  await send({ channel: PROVE_CHANNEL, kind: "started", id: work.id, total })
  const ticking = setInterval(() => void beat(), BEAT_MS)
  let proof: unknown
  try {
    // The attachment's stream is located before the leaves run: the base64 leaf holding it
    // publishes the decoded window the inflate proof is then held to.
    const pdf = pdfParts(work.headers, latin1(body))[0] ?? null
    // A PDF the reader cannot follow costs the attachment lanes, not the leaves.
    const streams = pdf ? await planStreams(body, plan, pdf).catch(() => null) : null
    const report = await proveBody(body, {
      ...options,
      ...(streams ? { decoded: streams.decoded } : {}),
      onProgress: (progress) => {
        done = progress.done
        stage = done === total ? STAGES.closing : STAGES.proving
        void beat()
      },
    })
    let attachment: AttachmentProof | null = null
    if (pdf && !streams) {
      const refusal = "the reader could not follow the PDF's content streams"
      attachment = { stream: { proved: false, refusal }, pages: { proved: false, refusal } }
    }
    if (pdf && streams) {
      // The leaves are a whole proof on their own; a lane the PDF defeats is recorded, not fatal.
      const port = await provingPort(options)
      const leaves = report.leaves.map((leaf) => leaf.claim)
      stage = STAGES.stream
      void beat()
      const stream = await proveStream(port, streams, leaves).catch(refused)
      stage = STAGES.pages
      void beat()
      const pages = await provePages(port, pdf, stream.proved ? stream.proof.claim : null)
        .then((proof) => ({ proved: true as const, proof }))
        .catch(refused)
      attachment = { stream, pages }
    }
    proof = {
      id: work.id,
      bytes: work.bytes,
      bodyDigest: hex(report.bodyDigest),
      leaves: report.leaves,
      keys: report.keys,
      timings: report.timings.map(({ claim: _claim, ...step }) => step),
      totalMs: report.totalMs,
      provedAt: Date.now(),
      attachment,
    }
  } catch (error) {
    await send({ channel: PROVE_CHANNEL, kind: "failed", id: work.id, error: text(error) })
    return
  } finally {
    clearInterval(ticking)
    lastWorkAt = Date.now()
  }

  // A proof that cannot be handed over is left as it is: storage still calls the job running, and
  // the watchdog runs it again. Reporting a delivery failure as a proving failure would throw away a
  // proof that was made.
  await send({ channel: PROVE_CHANNEL, kind: "done", id: work.id, proof })
}

const refused = (error: unknown) => ({ proved: false as const, refusal: text(error) })

/** The body as the MIME reader takes it: one char per byte. */
function latin1(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return out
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

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
