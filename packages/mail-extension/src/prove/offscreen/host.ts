/**
 * The document that proves.
 *
 * Loaded by `prove.html`, which the background worker opens as an offscreen document and which a
 * developer can also open directly as an extension page. Both are cross-origin isolated by the
 * manifest's COEP/COOP keys, which is what buys `SharedArrayBuffer` and therefore threads. Where
 * that holds and where it does not, measured:
 *
 *     extension page       crossOriginIsolated true,  every core
 *     offscreen document   crossOriginIsolated true,  every core
 *     content script       SharedArrayBuffer is not defined, one thread
 *     service worker       Worker is undefined — structurally impossible
 *
 * The message never leaves this document. It arrives as bytes from the background worker, is
 * chunked and hashed here, and what leaves is a proof.
 */

import { bundledArtifacts } from "../artifacts"
import { createBbPort, provingBlocked, provingEnvironment } from "../tree/bbPort"
import { type LeafOptions, type LeafReport, proveLeaves } from "../tree/orchestrate"
import type { ProvingPort } from "../tree/port"
import {
  decodeBody,
  isProveMessage,
  PROVE_CHANNEL,
  type ProbeResult,
  type ProveProgress,
  type ProveReply,
} from "./protocol"

/** One backend for the life of the document: it holds the CRS and the worker pool. */
let port: Promise<ProvingPort> | null = null

export interface HostOptions {
  threads?: number
  log?: (message: string) => void
  /** For the queue's remote path. Tests stand in a service; the document uses its own `fetch`. */
  fetchImpl?: typeof fetch
  pollMs?: number
}

export function probe(): ProbeResult {
  const env = provingEnvironment()
  return { ...env, blocked: provingBlocked(env) }
}

export async function provingPort(options: HostOptions = {}): Promise<ProvingPort> {
  port ??= createBbPort({
    artifacts: bundledArtifacts(),
    ...(options.threads !== undefined ? { threads: options.threads } : {}),
    ...(options.log ? { log: options.log } : {}),
  })
  return port
}

export async function proveBody(
  body: Uint8Array,
  options: HostOptions & LeafOptions = {},
): Promise<LeafReport> {
  return proveLeaves(body, await provingPort(options), options)
}

/**
 * Serve prove requests from the background worker.
 *
 * Progress goes back as its own message rather than on the reply, because a full-length body is
 * eleven proofs and minutes of wall time — a caller that hears nothing until the end cannot tell a
 * slow proof from a dead document.
 */
export function startProvingHost(options: HostOptions = {}): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isProveMessage(message)) return false

    if (message.kind === "probe") {
      sendResponse({ channel: PROVE_CHANNEL, kind: "probed", result: probe() } satisfies ProveReply)
      return false
    }
    // The queue's own traffic shares this channel and is served by `queue/runner.ts`.
    if (message.kind !== "prove") return false

    const onProgress = (progress: Omit<ProveProgress, "channel" | "kind">) =>
      chrome.runtime.sendMessage({ channel: PROVE_CHANNEL, kind: "progress", ...progress })

    proveBody(decodeBody(message.bodyBase64), { ...options, onProgress })
      .then((report) =>
        sendResponse({
          channel: PROVE_CHANNEL,
          kind: "proved",
          result: {
            leaves: report.leaves,
            keys: report.keys,
            timings: report.timings,
            totalMs: report.totalMs,
          },
        } satisfies ProveReply),
      )
      .catch((error: unknown) =>
        sendResponse({
          channel: PROVE_CHANNEL,
          kind: "failed",
          error: error instanceof Error ? error.message : String(error),
          // A seam that would not join will not join on the next attempt either.
          retryable: false,
        } satisfies ProveReply),
      )
    // Kept open for the async reply.
    return true
  })
}
