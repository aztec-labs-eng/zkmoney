/**
 * The bytes a message's signature covers, for the document that proves them.
 *
 * Which bytes those are is a DKIM question — the `c=` canonicalization, the gateway repair that
 * reproduced `bh=` — and only this worker holds the answer. Proving them is not this worker's job:
 * a service worker has no `Worker` at all, and MV3 terminates one long before a tree finishes. The
 * offscreen document proves; `proveQueue.ts` hands it these bytes.
 */

import {
  binaryToBytes,
  canonicalizeBody,
  parseCanonicalization,
  split,
  verifyMessage,
  type DkimVerification,
} from "@obsidion/mail-core"

import { getRawMessage } from "../gmail/client"
import { decodeBody, encodeBody } from "../prove/offscreen/protocol"
import { pdfPayload } from "../prove/tree/payload"
import { assertSignedPdfMime } from "../prove/tree/mimeAnchor"
import type { SignedBody } from "./messages"

/** Outcomes where a signature verified, and so where `bh=` is the sender's own. */
const VERIFIED = new Set(["verified-and-aligned", "verified-but-unaligned"])

export async function signedBodyFor(id: string): Promise<SignedBody> {
  const raw = await getRawMessage(id)
  const verification = await verifyMessage(raw, { allowExpired: true })
  const signed = signedBodyOf(id, verification, split(raw)?.headers ?? "")
  if (pdfPayload(signed.headers, decodeBody(signed.base64))) {
    assertSignedPdfMime(verification.preimage?.header ?? "", signed.headers)
  }
  return signed
}

/** The same bytes, for a caller holding a verification already — a scan verifies every message. */
export function signedBodyOf(
  id: string,
  verification: DkimVerification,
  headers: string,
): SignedBody {
  if (!verification.signedBody) throw new Error(`nothing to prove: ${verification.reason}`)
  const winner = verification.signatures.find((s) => VERIFIED.has(s.outcome))
  // Carried with the bytes: a cached proof is held against the `bh=` of the message it claims, and
  // a proof stored without one is a digest nobody can check.
  const bodyHash = winner?.tags?.bodyHash ?? null

  // The octets `bh=` covers are the CANONICAL ones, and the body half of `c=` says which algorithm
  // produced them. Relaxed collapses every run of whitespace inside a line, which most real mail
  // uses and most invoices contain, so a tree over the delivered body finishes at a digest the
  // signature never carried.
  const mode = parseCanonicalization(winner?.tags?.canonicalization ?? null)?.body ?? "simple"
  // Latin1 in, base64 across: `chrome.runtime.sendMessage` carries JSON, not a Uint8Array, and a
  // body that decodes to different bytes is a proof about a different message.
  const bytes = binaryToBytes(canonicalizeBody(verification.signedBody, mode))
  return { id, bytes: bytes.length, base64: encodeBody(bytes), headers, bodyHash }
}
