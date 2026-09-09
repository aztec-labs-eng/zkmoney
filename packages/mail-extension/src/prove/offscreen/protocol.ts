/**
 * What the background worker and the proving document say to each other.
 *
 * They are split because neither can do the other's job: a service worker has no `Worker` at all,
 * so it cannot prove, and only the worker holds the message the user picked. Everything crossing
 * this boundary is plain JSON — a `Uint8Array` does not survive `chrome.runtime.sendMessage`, so
 * the body travels base64.
 */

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

export type ProveRequest = ProveJob | ProbeJob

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

export const isProveMessage = (message: unknown): message is ProveRequest =>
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
