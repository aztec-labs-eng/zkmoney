/**
 * The proving document working through the queue.
 *
 * This is where a proof outlives the page that asked for it. An offscreen document is not a tab: it
 * has no visibility to lose, so nothing throttles or freezes it, and Chrome sets no lifetime limit
 * on a document opened for `WORKERS` — measured here, and `lifetime_enforcer_factories.cc` gives
 * every reason but `AUDIO_PLAYBACK` an enforcer that always reports the document active. Closing the
 * pay page does not touch a run.
 *
 * Work is PULLED, never pushed. The document asks for the next job when it is ready for one, so a
 * service worker killed at any moment has never handed a job to nobody. Nothing is held across a
 * proof either: every report is complete on arrival, which is what proving through the worker got
 * wrong before — a multi-minute reply outlives the worker that was waiting for it.
 *
 * `chrome.storage` is undefined here, so the document holds no pen. It reports; the worker writes.
 */

import { probe, proveBody, type HostOptions } from "../offscreen/host"
import {
  decodeBody,
  isProveMessage,
  PROVE_CHANNEL,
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
  const total = planLeaves(body).chunks.length
  const started = Date.now()
  let done = 0
  // Coarse, and the reader's rather than bb.js's: its own lines say things like "finished relation
  // check rounds" and belong in this document's log, not on a payment page.
  let stage = "starting the prover"
  const beat = () =>
    send({
      channel: PROVE_CHANNEL,
      kind: "beat",
      id: work.id,
      done,
      total,
      note: `${stage}, ${Math.round((Date.now() - started) / 1000)}s`,
    })

  await send({ channel: PROVE_CHANNEL, kind: "started", id: work.id, total })
  const ticking = setInterval(() => void beat(), BEAT_MS)
  try {
    const report = await proveBody(body, {
      ...options,
      onProgress: (progress) => {
        done = progress.done
        stage = done === total ? "closing the proof" : "proving"
        void beat()
      },
    })
    await send({
      channel: PROVE_CHANNEL,
      kind: "done",
      id: work.id,
      proof: {
        id: work.id,
        bytes: work.bytes,
        bodyDigest: hex(report.bodyDigest),
        leaves: report.leaves,
        keys: report.keys,
        timings: report.timings.map(({ claim: _claim, ...step }) => step),
        totalMs: report.totalMs,
        provedAt: Date.now(),
      },
    })
  } catch (error) {
    await send({ channel: PROVE_CHANNEL, kind: "failed", id: work.id, error: text(error) })
  } finally {
    clearInterval(ticking)
    lastWorkAt = Date.now()
  }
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
