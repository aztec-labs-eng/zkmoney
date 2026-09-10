/**
 * The background worker's handle on the proving document.
 *
 * A service worker cannot prove — `Worker` is undefined there, which is structural and not a
 * permissions problem — so it opens an offscreen document and asks. `chrome.offscreen` allows one
 * document per extension, so this keeps the one it made and reuses it: the document holds a 64 MiB
 * CRS and a pool of threads, and tearing it down between invoices would pay for both again.
 */

import {
  encodeBody,
  PROVE_CHANNEL,
  type ProbeResult,
  type ProveProgress,
  type ProveReply,
  type ProveRequest,
} from "./protocol"

/** The query is the document's own mark: only the copy the worker opened works the queue. */
const DOCUMENT = "prove.html?queue=1"

/** The proving document runs Web Workers, which is the reason Chrome's API recognises. */
const REASON = "WORKERS" as chrome.offscreen.Reason

let opening: Promise<void> | null = null

export async function ensureProvingDocument(): Promise<void> {
  opening ??= (async () => {
    const already = await chrome.offscreen.hasDocument()
    if (already) return
    await chrome.offscreen
      .createDocument({
        url: DOCUMENT,
        reasons: [REASON],
        justification: "Proves an invoice in the browser so the message never reaches a server.",
      })
      // Two callers can pass `hasDocument` together, and only one of them makes the document.
      .catch((error: unknown) => {
        if (!/single offscreen/i.test(String(error))) throw error
      })
  })().catch((error: unknown) => {
    // A failed open must not poison every later attempt.
    opening = null
    throw error
  })
  const held = opening
  // Cleared once open: the document closes itself when it has had nothing to prove for a while,
  // and a memo that outlived it would answer for a document that is gone.
  await held
  opening = null
  return held
}

async function ask(request: ProveRequest): Promise<ProveReply> {
  await ensureProvingDocument()
  const reply = (await chrome.runtime.sendMessage(request)) as ProveReply | undefined
  if (!reply || reply.channel !== PROVE_CHANNEL)
    throw new Error("the proving document did not answer")
  return reply
}

/** What the proving document's environment offers. Cheap: nothing is loaded to answer it. */
export async function probeProving(): Promise<ProbeResult> {
  const reply = await ask({ channel: PROVE_CHANNEL, kind: "probe" })
  if (reply.kind !== "probed") throw new Error("probe did not answer")
  return reply.result
}

export interface LocalProveResult {
  claim: unknown
  proof: string[]
  timings: unknown[]
  totalMs: number
}

export async function proveInDocument(
  body: Uint8Array,
  now: number,
  onProgress?: (progress: ProveProgress) => void,
): Promise<LocalProveResult> {
  const listener = (message: unknown) => {
    const progress = message as ProveProgress
    if (progress?.channel === PROVE_CHANNEL && progress.kind === "progress") onProgress?.(progress)
  }
  if (onProgress) chrome.runtime.onMessage.addListener(listener)
  try {
    const reply = await ask({
      channel: PROVE_CHANNEL,
      kind: "prove",
      bodyBase64: encodeBody(body),
      now,
    })
    if (reply.kind === "failed") throw new Error(reply.error)
    if (reply.kind !== "proved") throw new Error("the proving document answered with no proof")
    return reply.result as LocalProveResult
  } finally {
    if (onProgress) chrome.runtime.onMessage.removeListener(listener)
  }
}
