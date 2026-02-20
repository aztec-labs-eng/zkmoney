import { Fr } from "@aztec/foundation/curves/bn254"
import type { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { PRIVATE_LOG_SIZE_IN_FIELDS } from "@aztec/constants"

const DOMAIN_SEPARATOR = Buffer.from("OBSIDION_RECEIPT_V0", "ascii")

// ---------------------------------------------------------------------------
// Payload construction
// ---------------------------------------------------------------------------

/**
 * Build the canonical RECEIPT_PAYLOAD_V0 byte buffer.
 *
 * Layout:
 *   "OBSIDION_RECEIPT_V0"           (19 bytes, ASCII domain separator)
 *   || receipt_id.toBuffer()        (32 bytes)
 *   || note_hash_inner.toBuffer()   (32 bytes)
 *   || amount (u128 BE)             (16 bytes)
 *   || recipient_user_id.toBuffer() (32 bytes)
 *   || sender_tpk_m_hash.toBuffer() (32 bytes)
 *
 * Total: 163 bytes
 */
export function buildReceiptPayload(fields: {
  receiptId: Fr
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  senderTpkMHash: Fr
}): Buffer {
  const amountBuf = Buffer.alloc(16)
  let remaining = fields.amount
  for (let i = 15; i >= 0; i--) {
    amountBuf[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }

  return Buffer.concat([
    DOMAIN_SEPARATOR,
    fields.receiptId.toBuffer(),
    fields.noteHashInner.toBuffer(),
    amountBuf,
    fields.recipientUserId.toBuffer(),
    fields.senderTpkMHash.toBuffer(),
  ])
}

// ---------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------

const schnorr = new Schnorr()

export async function signReceipt(
  payload: Buffer,
  senderTskM: GrumpkinScalar,
): Promise<SchnorrSignature> {
  const hash = sha256(payload)
  return schnorr.constructSignature(hash, senderTskM)
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export async function verifyReceiptSignature(
  payload: Buffer,
  senderTpkM: Point,
  sig: SchnorrSignature,
): Promise<boolean> {
  const hash = sha256(payload)
  return schnorr.verifySignature(hash, senderTpkM, sig)
}

/**
 * Verify that a Grumpkin public key matches an expected Poseidon2 hash.
 *
 * Uses `Point.hash()` which computes `poseidon2Hash([x, y, isInfinite])`.
 * This binds the `tpk_m` point to the `tpk_m_hash` stored in the receipt,
 * preventing an attacker from substituting a different key that happens to
 * produce a valid signature.
 */
export async function verifyTpkMHashConsistency(
  tpkM: Point,
  expectedHash: Fr,
): Promise<boolean> {
  const computed = await tpkM.hash()
  return computed.equals(expectedHash)
}

// ---------------------------------------------------------------------------
// Serialization helpers
// ---------------------------------------------------------------------------

export function pointToHex(p: Point): string {
  return p.toBuffer().toString("hex")
}

export function pointFromHex(hex: string): Point {
  return Point.fromBuffer(Buffer.from(hex, "hex"))
}

export function schnorrSigToHex(sig: SchnorrSignature): string {
  return sig.toBuffer().toString("hex")
}

export function schnorrSigFromHex(hex: string): SchnorrSignature {
  return SchnorrSignature.fromBuffer(Buffer.from(hex, "hex"))
}

// ---------------------------------------------------------------------------
// Capsule encoding / decoding (Field-array transport)
// ---------------------------------------------------------------------------

/**
 * Encode a signed receipt into an array of `Fr` fields suitable for capsule
 * transport via `emit_private_log`. Padded to `PRIVATE_LOG_SIZE_IN_FIELDS`.
 *
 * Layout (9 useful fields, rest zero-padded):
 *   [0]  receiptId
 *   [1]  noteHashInner
 *   [2]  amount (as Fr)
 *   [3]  recipientUserId
 *   [4]  senderTpkMHash
 *   [5]  senderTpkM.x
 *   [6]  senderTpkM.y
 *   [7]  schnorrSig first 32 bytes as Fr
 *   [8]  schnorrSig last 32 bytes as Fr
 *   [9..17] zero padding
 */
export function encodeReceiptForCapsule(fields: {
  receiptId: Fr
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  senderTpkMHash: Fr
  senderTpkM: Point
  schnorrSig: SchnorrSignature
}): Fr[] {
  const sigBuf = fields.schnorrSig.toBuffer()
  const sigHi = Fr.fromBuffer(sigBuf.subarray(0, 32))
  const sigLo = Fr.fromBuffer(sigBuf.subarray(32, 64))

  const data: Fr[] = [
    fields.receiptId,
    fields.noteHashInner,
    new Fr(fields.amount),
    fields.recipientUserId,
    fields.senderTpkMHash,
    fields.senderTpkM.x,
    fields.senderTpkM.y,
    sigHi,
    sigLo,
  ]

  while (data.length < PRIVATE_LOG_SIZE_IN_FIELDS) {
    data.push(Fr.ZERO)
  }
  return data
}

/**
 * Decode a receipt from the Field array emitted via private log.
 * Returns all fields needed to reconstruct a `ReceiptRecord`.
 */
export function decodeReceiptFromLog(logFields: Fr[]): {
  receiptId: Fr
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  senderTpkMHash: Fr
  senderTpkM: Point
  schnorrSig: SchnorrSignature
} {
  const receiptId = logFields[0]!
  const noteHashInner = logFields[1]!
  const amount = logFields[2]!.toBigInt()
  const recipientUserId = logFields[3]!
  const senderTpkMHash = logFields[4]!
  const senderTpkM = new Point(logFields[5]!, logFields[6]!, false)
  const sigBuf = Buffer.concat([logFields[7]!.toBuffer(), logFields[8]!.toBuffer()])
  const schnorrSig = SchnorrSignature.fromBuffer(sigBuf)

  return {
    receiptId,
    noteHashInner,
    amount,
    recipientUserId,
    senderTpkMHash,
    senderTpkM,
    schnorrSig,
  }
}
