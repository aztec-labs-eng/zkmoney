/**
 * Prove one message's signed body, in the reader's own browser.
 *
 * The body is the same one the card read: whatever reproduced `bh=`, never the delivered bytes. It
 * is chunked and run through the recursion tree in an offscreen document, so the message reaches no
 * server — that is the whole reason the tree exists.
 *
 * What comes back is the tree's claim over the whole body, not the root's. The root binds the DKIM
 * signature and the destination on top of it and does not prove yet, so this settles the figure and
 * says so; `pay.ts` is what tells the reader which half is which.
 */

import { binaryToBytes, verifyMessage } from "@obsidion/mail-core"

import { getRawMessage } from "../gmail/client"
import { proveInDocument } from "../prove/offscreen/client"
import type { InvoiceProof } from "./messages"
import type { RangeClaim } from "../prove/tree/claim"

/** Progress crosses back to the page as its own event: a tree is minutes of wall time. */
export const PROVE_PROGRESS = "PROVE_PROGRESS"

export async function proofFor(id: string): Promise<InvoiceProof> {
  const raw = await getRawMessage(id)
  const verification = await verifyMessage(raw, { allowExpired: true })
  if (!verification.signedBody) {
    throw new Error(`nothing to prove: ${verification.reason}`)
  }

  const body = binaryToBytes(verification.signedBody)
  const started = Date.now()
  const result = await proveInDocument(body, Math.floor(started / 1000), (p) => {
    void chrome.runtime
      .sendMessage({
        type: PROVE_PROGRESS,
        id,
        done: p.done,
        total: p.total,
        label: `${p.stage} ${p.label}`,
      })
      .catch(() => {})
  })

  const claim = result.claim as RangeClaim
  return {
    id,
    bytes: body.length,
    // The tree hashes the body it was handed; a digest that is not the signed body's would be a
    // proof about other bytes, and the reader has no way to see that from the figure alone.
    bodyDigest: claim.bodyDigest.join(""),
    candidates: claim.candCount,
    minorUnits: claim.maxMinor,
    proofFields: result.proof.length,
    totalMs: Date.now() - started,
  }
}
