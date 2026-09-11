/**
 * The extension's demo invoices, as its queue would hand them to `/prove/invoice`: the canonical
 * signed body, the header block, and the `bh=` it saw. Signed with the corpus key, which the
 * records file publishes and no DNS does.
 */

import { fileURLToPath } from "node:url"

import {
  binaryToBytes,
  canonicalizeBody,
  parseCanonicalization,
  split,
  verifyMessage,
} from "@obsidion/mail-core"

import {
  attachedMessage,
  printedMessage,
  type DemoMessage,
} from "../../../../mail-extension/test/e2e/message.ts"
import { recordsLookup } from "../../src/invoice/keys.js"

export const KEY_RECORDS = fileURLToPath(
  new URL("../../../../mail-extension/test/fixtures/corpus/keys.json", import.meta.url),
)

export const corpusLookup = () => recordsLookup(KEY_RECORDS)

export interface QueuedInvoice {
  body: string
  headers: string
  bodyHash: string | null
  raw: Uint8Array
}

export async function queued(message: DemoMessage): Promise<QueuedInvoice> {
  const verification = await verifyMessage(message.raw, { lookupKey: corpusLookup() })
  if (!verification.signedBody) throw new Error(`demo does not verify: ${verification.reason}`)
  const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
  const mode = parseCanonicalization(winner?.tags?.canonicalization ?? null)?.body ?? "simple"
  const bytes = binaryToBytes(canonicalizeBody(verification.signedBody, mode))
  return {
    body: Buffer.from(bytes).toString("base64"),
    headers: split(message.raw)?.headers ?? "",
    bodyHash: winner?.tags?.bodyHash ?? null,
    raw: message.raw,
  }
}

export const attached = () => queued(attachedMessage())
export const printed = () => queued(printedMessage())
