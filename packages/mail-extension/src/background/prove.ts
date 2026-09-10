/**
 * The bytes a message's signature covers, for the page that proves them.
 *
 * Which bytes those are is a DKIM question — the `c=` canonicalization, the gateway repair that
 * reproduced `bh=` — and only this worker holds the answer. Proving them is not this worker's job:
 * a service worker has no `Worker` at all, and MV3 terminates one long before a tree finishes.
 * `pay.ts` proves in its own page, which is cross-origin isolated by the manifest and lives as long
 * as its tab.
 */

import { verifyMessage } from "@obsidion/mail-core"

import { getRawMessage } from "../gmail/client"
import { encodeBody } from "../prove/offscreen/protocol"
import type { SignedBody } from "./messages"

/** Outcomes where a signature verified, and so where `bh=` is the sender's own. */
const VERIFIED = new Set(["verified-and-aligned", "verified-but-unaligned"])

export async function signedBodyFor(id: string): Promise<SignedBody> {
  const raw = await getRawMessage(id)
  const verification = await verifyMessage(raw, { allowExpired: true })
  if (!verification.signedBody) throw new Error(`nothing to prove: ${verification.reason}`)
  // Carried with the bytes: a cached proof is held against the `bh=` of the message it claims, and
  // a proof stored without one is a digest nobody can check.
  const bodyHash = verification.signatures.find((s) => VERIFIED.has(s.outcome))?.tags?.bodyHash ?? null

  // Latin1 in, base64 across: `chrome.runtime.sendMessage` carries JSON, not a Uint8Array, and a
  // body that decodes to different bytes is a proof about a different message.
  const bytes = new Uint8Array(verification.signedBody.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = verification.signedBody.charCodeAt(i) & 0xff
  return { id, bytes: bytes.length, base64: encodeBody(bytes), bodyHash }
}
