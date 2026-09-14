/**
 * What the background worker and the proving document say to each other.
 *
 * They are split because neither can do the other's job: a service worker has no `Worker` at all,
 * so it cannot prove, and only the worker holds the message the user picked. Everything crossing
 * this boundary is plain JSON — a `Uint8Array` does not survive `chrome.runtime.sendMessage`, so
 * the body travels base64.
 */

import type { ProverConfig, ProverVia } from "../prover"

export const PROVE_CHANNEL = "invoice-prove"

export interface ProveJob {
  channel: typeof PROVE_CHANNEL
  kind: "prove"
  /** The signed body, base64. Chunked and hashed by the document; never sent anywhere else. */
  bodyBase64: string
  /** Seconds. Goes into the root proof as `now`. */
  now: number
}

export interface ProbeJob {
  channel: typeof PROVE_CHANNEL
  kind: "probe"
}

/** The worker telling the document there is work. Carries nothing: the queue is in storage. */
export interface PumpJob {
  channel: typeof PROVE_CHANNEL
  kind: "pump"
}

/** The worker asking the document to give up the run it holds, because a fresh one replaces it. */
export interface StopJob {
  channel: typeof PROVE_CHANNEL
  kind: "stop"
  id: string
}

export type ProveRequest = ProveJob | ProbeJob | PumpJob | StopJob

/**
 * What the document says while it works through the queue.
 *
 * It reports rather than writes, because `chrome.storage` is undefined in an offscreen document —
 * measured on Chrome 149, where `chrome.runtime` is the only extensions API it has. So the worker
 * holds the pen. Each report stands on its own: the worker persists what arrives and is free to be
 * killed between two of them, which is the failure that broke proving through the worker before.
 * A page listening on the same channel gets the progress live, and one that opens later reads the
 * same figures back out of storage.
 */
export type QueueReport =
  /** Give me the next job. Answered with `QueuedWork`, or null when the queue is empty. */
  | { channel: typeof PROVE_CHANNEL; kind: "take" }
  | { channel: typeof PROVE_CHANNEL; kind: "started"; id: string; total: number }
  | {
      channel: typeof PROVE_CHANNEL
      kind: "beat"
      id: string
      done: number
      total: number
      stage: ProveStage
    }
  | { channel: typeof PROVE_CHANNEL; kind: "done"; id: string; proof: unknown }
  | { channel: typeof PROVE_CHANNEL; kind: "failed"; id: string; error: string }
  /** The prover it was sent to did not take the job, so the document is proving it here. */
  | { channel: typeof PROVE_CHANNEL; kind: "rerouted"; id: string; reason: string }
  /** The service took the job under this id; a cancel is sent there. */
  | { channel: typeof PROVE_CHANNEL; kind: "remote"; id: string; remoteId: string; baseUrl: string }
  /** What proving found where it runs, recorded once per document. */
  | { channel: typeof PROVE_CHANNEL; kind: "env"; env: ProbeResult }

/**
 * Where a run has got to, coarsely, in the reader's words rather than bb.js's — its own lines say
 * things like "finished relation check rounds" and belong in the document's log.
 */
export const STAGES = {
  starting: "starting the prover",
  proving: "proving",
  closing: "closing the proof",
  stream: "proving the attachment's stream",
  pages: "proving the attachment's pages",
} as const

export type ProveStage = (typeof STAGES)[keyof typeof STAGES]

/** A job as the document receives it: the bytes, and nothing about where they came from. */
export interface QueuedWork {
  id: string
  bodyBase64: string
  /** The message's header block, which is where the body's part boundaries are named. */
  headers: string
  bytes: number
  /** `bh=` from the signature that verified. The proving service checks it against the message. */
  bodyHash: string | null
  /** Where to prove. The document has no storage, so the keeper reads the setting and sends it. */
  prover?: ProverConfig
  /** How that was chosen. A prover the reader chose is held to; one the keeper found is not. */
  via?: ProverVia
}

export interface ProveProgress {
  channel: typeof PROVE_CHANNEL
  kind: "progress"
  done: number
  total: number
  stage: string
  label: string
  ms: number
}

export interface ProbeResult {
  crossOriginIsolated: boolean
  hardwareConcurrency: number
  sharedArrayBuffer: boolean
  workers: boolean
  /** Why proving cannot run here, or null. */
  blocked: string | null
}

export type ProveReply =
  | { channel: typeof PROVE_CHANNEL; kind: "probed"; result: ProbeResult }
  | { channel: typeof PROVE_CHANNEL; kind: "proved"; result: unknown }
  | { channel: typeof PROVE_CHANNEL; kind: "failed"; error: string; retryable: boolean }

export const isProveMessage = (message: unknown): message is ProveRequest | QueueReport =>
  typeof message === "object" && message !== null && (message as ProveJob).channel === PROVE_CHANNEL

/**
 * The body's trip across `chrome.runtime.sendMessage`, which carries JSON and not `Uint8Array`.
 *
 * Both halves live here rather than one on each side of the boundary: a body that decodes to
 * different bytes than were encoded is a tree that hashes something the signature does not cover,
 * and the failure would surface as a body-hash mismatch at the root with nothing pointing here.
 */
export function encodeBody(bytes: Uint8Array): string {
  let binary = ""
  // Chunked: `String.fromCharCode(...bytes)` blows the argument limit on an 85 KiB body.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

export function decodeBody(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
