/**
 * Rule 2 for the invoice tree: the signature is re-verified here, over the bytes that arrived.
 *
 * The queue holds the canonicalised signed body and the delivered header block, so the message is
 * put back together and the reference verifier runs on it. Canonicalisation is idempotent, so the
 * body hash lands where the sender left it, and the only thing a caller can have changed is the
 * bytes it wants proved — which is the check: the body handed over must be, byte for byte, the
 * body the signature covers. A relaxed header canonicalisation reads the unfolded block the queue
 * keeps exactly as it reads the delivered one; a simple one does not, and such a message is
 * refused rather than proved.
 */

import { createPublicKey } from "node:crypto"

import { rsaWidth, SUPPORTED_RSA_BITS } from "../../../../mail-extension/src/prove/tree/dkim.js"
import { HttpError } from "../httpError.js"
import {
  binaryToBytes,
  canonicalizeBody,
  isVerifiedSender,
  parseCanonicalization,
  verifyMessage,
  type KeyLookup,
} from "../witness/oracle.js"

const refuse = (reason: string): HttpError => new HttpError(422, reason, { details: { reason } })

const mismatch = (field: string): HttpError =>
  new HttpError(409, "the request does not match the message", {
    details: { reason: "anchor_mismatch", field },
  })

export async function verifyInvoice(
  headerBlock: string,
  body: Uint8Array,
  bodyHash: string | null,
  lookupKey?: KeyLookup,
): Promise<void> {
  const raw = Buffer.concat([Buffer.from(headerBlock, "latin1"), Buffer.from("\r\n\r\n"), body])
  const verification = await verifyMessage(raw, {
    allowExpired: true,
    ...(lookupKey ? { lookupKey } : {}),
  })
  if (!isVerifiedSender(verification) || !verification.signedBody) {
    throw refuse(verification.reason)
  }
  assertCircuitKey(verification.preimage?.publicKey ?? null)
  const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
  const mode = parseCanonicalization(winner?.tags?.canonicalization ?? null)?.body ?? "simple"
  const canonical = binaryToBytes(canonicalizeBody(verification.signedBody, mode))
  if (!Buffer.from(canonical).equals(Buffer.from(body))) throw mismatch("body")
  if (bodyHash !== null && (winner?.tags?.bodyHash ?? null) !== bodyHash) throw mismatch("bodyHash")
}

/**
 * A key the escrow cannot verify is refused here, before any leaf is proved: the key enters only the
 * escrow's DKIM witness, after the tree, minutes in.
 */
function assertCircuitKey(spki: Uint8Array | null): void {
  const details = spki
    ? createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" })
    : null
  const bits = details?.asymmetricKeyDetails?.modulusLength
  if (details?.asymmetricKeyType === "rsa" && bits !== undefined && rsaWidth(bits) !== null) return
  const what =
    details?.asymmetricKeyType === "rsa"
      ? `${bits}-bit RSA`
      : details?.asymmetricKeyType ?? "absent"
  const widths = SUPPORTED_RSA_BITS.join("- and ")
  throw new HttpError(
    422,
    `the sender's DKIM key is ${what}; the escrow verifies ${widths}-bit RSA keys`,
    { details: { reason: "key_unsupported" } },
  )
}
