import { Ecdsa, EcdsaSignature } from "@aztec/foundation/crypto/ecdsa"
import { Fr } from "@aztec/foundation/curves/bn254"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { Fieldable } from "@aztec/foundation/serialize"

const DOMAIN_SEPARATOR = Buffer.from("OBSIDION_RECEIPT_V3", "ascii")
const CHANGE_DOMAIN = Buffer.from("OBSIDION_CHANGE_V1", "ascii")

// ---------------------------------------------------------------------------
// P256 mock signer (kept for tests that manually sign receipts)
// ---------------------------------------------------------------------------

export interface P256Signer {
  privateKey: Buffer // 32 bytes
  publicKey: Buffer // 64 bytes (x || y)
}

const ecdsa = new Ecdsa("secp256r1")

export async function createMockP256Signer(): Promise<P256Signer> {
  const privateKey = Fr.random().toBuffer()
  const publicKey = await ecdsa.computePublicKey(privateKey)
  return { privateKey, publicKey }
}

// ---------------------------------------------------------------------------
// AssertionProvider — injectable sign/verify interface
// ---------------------------------------------------------------------------

export interface AssertionProvider {
  /** The public key used by this provider (64 bytes, x || y). */
  publicKey: Buffer
  /** Sign a receipt/change payload and return the ECDSA signature. */
  sign(payload: Buffer): Promise<EcdsaSignature>
  /** Verify a signature against a payload and public key. */
  verify(payload: Buffer, pubKey: Buffer, sig: EcdsaSignature): Promise<boolean>
}

/**
 * Default AssertionProvider backed by bare ECDSA P256.
 * Wraps a P256Signer for backwards compatibility.
 */
export class P256AssertionProvider implements AssertionProvider {
  public readonly publicKey: Buffer

  constructor(public readonly signer: P256Signer) {
    this.publicKey = signer.publicKey
  }

  async sign(payload: Buffer): Promise<EcdsaSignature> {
    const hash = sha256(payload)
    return ecdsa.constructSignature(hash, this.signer.privateKey)
  }

  async verify(payload: Buffer, pubKey: Buffer, sig: EcdsaSignature): Promise<boolean> {
    const hash = sha256(payload)
    return ecdsa.verifySignature(hash, pubKey, sig)
  }
}

/** Create a P256AssertionProvider from a freshly generated mock key pair. */
export async function createMockAssertionProvider(): Promise<P256AssertionProvider> {
  const signer = await createMockP256Signer()
  return new P256AssertionProvider(signer)
}

// ---------------------------------------------------------------------------
// Key hashing helpers
// ---------------------------------------------------------------------------

export function computeSenderKeyHash(pubKey: Buffer): Promise<Fr> {
  return poseidon2Hash(packBytesToFields(pubKey))
}

export function computeTpkMHash(...coords: Fieldable[]): Promise<Fr> {
  return poseidon2Hash(coords)
}

export function computeUserId(tpkMHash: Fr, keyHash: Fr): Promise<Fr> {
  return poseidon2Hash([tpkMHash, keyHash])
}

// ---------------------------------------------------------------------------
// Payload construction
// ---------------------------------------------------------------------------

function u128be(value: bigint): Buffer {
  const buf = Buffer.alloc(16)
  let remaining = value
  for (let i = 15; i >= 0; i--) {
    buf[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return buf
}

function u64be(value: bigint): Buffer {
  const buf = Buffer.alloc(8)
  let remaining = value
  for (let i = 7; i >= 0; i--) {
    buf[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return buf
}

/**
 * Build the canonical RECEIPT_PAYLOAD_V4 byte buffer.
 *
 * Layout:
 *   "OBSIDION_RECEIPT_V3"           (19 bytes, ASCII domain separator)
 *   || note_hash_inner.toBuffer()   (32 bytes)
 *   || amount (u128 BE)             (16 bytes)
 *   || escrow_anchor_hash.toBuffer()(32 bytes)
 *   || sender_tpk_m_hash.toBuffer() (32 bytes)
 *   || sender_key_hash.toBuffer()   (32 bytes)
 *   || l1_block_number (u64 BE)     (8 bytes)
 *
 * Total: 171 bytes
 */
export function buildReceiptPayload(fields: {
  noteHashInner: Fr
  amount: bigint
  escrowAnchorHash?: Fr
  senderTpkMHash: Fr
  senderKeyHash: Fr
  l1BlockNumber: bigint
}): Buffer {
  return Buffer.concat([
    DOMAIN_SEPARATOR,
    fields.noteHashInner.toBuffer(),
    u128be(fields.amount),
    (fields.escrowAnchorHash ?? Fr.ZERO).toBuffer(),
    fields.senderTpkMHash.toBuffer(),
    fields.senderKeyHash.toBuffer(),
    u64be(fields.l1BlockNumber),
  ])
}

// ---------------------------------------------------------------------------
// Signing (ECDSA secp256r1 / P256)
// ---------------------------------------------------------------------------

export async function signReceipt(payload: Buffer, privateKey: Buffer): Promise<EcdsaSignature> {
  const hash = sha256(payload)
  return ecdsa.constructSignature(hash, privateKey)
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export async function verifyReceiptSignature(
  payload: Buffer,
  pubKey: Buffer,
  sig: EcdsaSignature,
): Promise<boolean> {
  const hash = sha256(payload)
  return ecdsa.verifySignature(hash, pubKey, sig)
}

export async function verifySenderKeyHashConsistency(
  pubKey: Buffer,
  expectedHash: Fr,
): Promise<boolean> {
  const computed = await computeSenderKeyHash(pubKey)
  return computed.equals(expectedHash)
}

// ---------------------------------------------------------------------------
// Serialization helpers
// ---------------------------------------------------------------------------

export function pubKeyToHex(pubKey: Buffer): string {
  return pubKey.toString("hex")
}

export function pubKeyFromHex(hex: string): Buffer {
  return Buffer.from(hex, "hex")
}

export function ecdsaSigToHex(sig: EcdsaSignature): string {
  return sig.toBuffer().toString("hex")
}

export function ecdsaSigFromHex(hex: string): EcdsaSignature {
  return EcdsaSignature.fromBuffer(Buffer.from(hex, "hex"))
}

// ---------------------------------------------------------------------------
// Byte-safe Field packing (31 bytes per field to avoid modular reduction)
// ---------------------------------------------------------------------------

const BYTES_PER_FIELD = 31

function packBytesToFields(bytes: Buffer): Fr[] {
  const fields: Fr[] = []
  for (let i = 0; i < bytes.length; i += BYTES_PER_FIELD) {
    const chunk = bytes.subarray(i, Math.min(i + BYTES_PER_FIELD, bytes.length))
    const padded = Buffer.alloc(32)
    chunk.copy(padded, 32 - chunk.length)
    fields.push(Fr.fromBuffer(padded))
  }
  return fields
}

function unpackFieldsToBytes(fields: Fr[], totalBytes: number): Buffer {
  const result = Buffer.alloc(totalBytes)
  let offset = 0
  for (const field of fields) {
    const buf = field.toBuffer()
    const chunkLen = Math.min(BYTES_PER_FIELD, totalBytes - offset)
    buf.copy(result, offset, 32 - chunkLen, 32)
    offset += chunkLen
  }
  return result
}

// ---------------------------------------------------------------------------
// Capsule encoding / decoding (Field-array transport)
// ---------------------------------------------------------------------------

// pubkey_x(32) + pubkey_y(32) + sig_r(32) + sig_s(32) + sig_v(1) = 129 bytes
const CRYPTO_BLOB_LEN = 129
const CRYPTO_FIELD_COUNT = Math.ceil(CRYPTO_BLOB_LEN / BYTES_PER_FIELD) // 5

export interface DecodedRecipientEvent {
  noteHashInner: Fr
  amount: bigint
  escrowAnchorHash: Fr
  senderTpkMHash: Fr
  l1BlockNumber: bigint
  senderPubKey: Buffer
  ecdsaSig: EcdsaSignature
}

/** @deprecated Use DecodedRecipientEvent instead */
export type DecodedReceiptEvent = DecodedRecipientEvent

export interface DecodedSenderEvent {
  recipientNoteHashInner: Fr
  transferAmount: bigint
  noteRandomness: Fr
  senderTpkMHash: Fr
  l1BlockNumber: bigint
  senderPubKey: Buffer
  ecdsaSig: EcdsaSignature
}

/** @deprecated Use DecodedSenderEvent instead */
export type DecodedSenderChangeEvent = DecodedSenderEvent

/**
 * Check whether a decoded sender-change event is a zero-change sentinel
 * (all-zero crypto blob emitted unconditionally by the contract when there
 * is no actual change note).
 */
export function isSentinelSenderEvent(decoded: DecodedSenderEvent): boolean {
  return decoded.senderPubKey.every((b) => b === 0)
}

/** @deprecated Use isSentinelSenderEvent instead */
export const isSentinelSenderChangeEvent = isSentinelSenderEvent

// ---------------------------------------------------------------------------
// Merged transfer capsule (16 fields)
// ---------------------------------------------------------------------------

function buildCryptoBlob(pubKey: Buffer, sig: EcdsaSignature): Buffer {
  return Buffer.concat([pubKey, sig.r, sig.s, sig.v])
}

function decodeCryptoBlob(fields: Fr[]): { pubKey: Buffer; sig: EcdsaSignature } {
  const blob = unpackFieldsToBytes(fields, CRYPTO_BLOB_LEN)
  const pubKey = Buffer.from(blob.subarray(0, 64))
  const sigR = Buffer.from(blob.subarray(64, 96))
  const sigS = Buffer.from(blob.subarray(96, 128))
  const sigV = Buffer.from(blob.subarray(128, 129))
  return { pubKey, sig: new EcdsaSignature(sigR, sigS, sigV) }
}

/**
 * Encode a signed recipient event **and** sender event into a single 16-field
 * `Fr[]` for capsule transport at slot `noteRandomness`.
 *
 * Layout:
 *   [0]     noteHashInner              (shared)
 *   [1]     amount (as Fr)             (shared = transferAmount)
 *   [2]     escrowAnchorHash           (recipient-only; Fr.ZERO for normal transfers)
 *   [3]     noteRandomness             (sender-only)
 *   [4]     senderTpkMHash             (shared)
 *   [5]     l1BlockNumber (as Fr)      (shared)
 *   [6..10] recipient crypto blob      (pubkey 64 || recipient sig 65)
 *   [11..15] sender crypto blob        (pubkey 64 || sender sig 65)
 *                                       — all zeros for zero-change transfers
 *
 * For zero-change transfers, omit `senderPubKey` and `senderSig`; the sender
 * crypto fields default to zero, producing a sentinel `SenderEvent`
 * that `PxeDataSource` filters out.
 */
export function encodeTransferCapsule(fields: {
  noteHashInner: Fr
  amount: bigint
  escrowAnchorHash?: Fr
  noteRandomness: Fr
  senderTpkMHash: Fr
  l1BlockNumber: bigint
  receiptPubKey: Buffer
  receiptSig: EcdsaSignature
  senderPubKey?: Buffer
  senderSig?: EcdsaSignature
}): Fr[] {
  const receiptBlob = buildCryptoBlob(fields.receiptPubKey, fields.receiptSig)

  const senderBlob =
    fields.senderPubKey && fields.senderSig
      ? buildCryptoBlob(fields.senderPubKey, fields.senderSig)
      : Buffer.alloc(CRYPTO_BLOB_LEN)

  return [
    fields.noteHashInner, // [0]
    new Fr(fields.amount), // [1]
    fields.escrowAnchorHash ?? Fr.ZERO, // [2]
    fields.noteRandomness, // [3]
    fields.senderTpkMHash, // [4]
    new Fr(fields.l1BlockNumber), // [5]
    ...packBytesToFields(receiptBlob), // [6-10]
    ...packBytesToFields(senderBlob), // [11-15]
  ]
}

/**
 * Decode a recipient event from a Field array (decrypted private-event packed fields).
 *
 * The on-chain `RecipientEvent` has 10 fields:
 *   [0] noteHashInner, [1] amount, [2] escrowAnchorHash,
 *   [3] senderTpkMHash, [4] l1BlockNumber, [5-9] crypto blob
 */
export function decodeRecipientEventFromFields(logFields: Fr[]): DecodedRecipientEvent {
  const noteHashInner = logFields[0]!
  const amount = logFields[1]!.toBigInt()
  const escrowAnchorHash = logFields[2]!
  const senderTpkMHash = logFields[3]!
  const l1BlockNumber = logFields[4]!.toBigInt()

  const { pubKey: senderPubKey, sig: ecdsaSig } = decodeCryptoBlob(
    logFields.slice(5, 5 + CRYPTO_FIELD_COUNT),
  )

  return {
    noteHashInner,
    amount,
    escrowAnchorHash,
    senderTpkMHash,
    l1BlockNumber,
    senderPubKey,
    ecdsaSig,
  }
}

/** @deprecated Use decodeRecipientEventFromFields instead */
export const decodeReceiptFromFields = decodeRecipientEventFromFields

// ---------------------------------------------------------------------------
// SenderChangeEvent payload, encoding, and decoding
// ---------------------------------------------------------------------------

/**
 * Build the canonical SENDER_CHANGE_PAYLOAD_V1 byte buffer.
 *
 * Layout:
 *   "OBSIDION_CHANGE_V1"              (18 bytes, ASCII domain separator)
 *   || recipientNoteHashInner          (32 bytes)
 *   || transferAmount (u128 BE)        (16 bytes)
 *   || noteRandomness                  (32 bytes)
 *   || senderTpkMHash                  (32 bytes)
 *   || senderKeyHash                   (32 bytes)
 *   || l1BlockNumber (u64 BE)          (8 bytes)
 *
 * Total: 170 bytes
 */
export function buildSenderChangePayload(fields: {
  recipientNoteHashInner: Fr
  transferAmount: bigint
  noteRandomness: Fr
  senderTpkMHash: Fr
  senderKeyHash: Fr
  l1BlockNumber: bigint
}): Buffer {
  return Buffer.concat([
    CHANGE_DOMAIN,
    fields.recipientNoteHashInner.toBuffer(),
    u128be(fields.transferAmount),
    fields.noteRandomness.toBuffer(),
    fields.senderTpkMHash.toBuffer(),
    fields.senderKeyHash.toBuffer(),
    u64be(fields.l1BlockNumber),
  ])
}

/**
 * Decode a sender event from a Field array (decrypted private event).
 *
 * The on-chain `SenderEvent` has 10 fields:
 *   [0] recipientNoteHashInner, [1] transferAmount, [2] noteRandomness,
 *   [3] senderTpkMHash, [4] l1BlockNumber, [5-9] crypto blob
 */
export function decodeSenderEventFromFields(logFields: Fr[]): DecodedSenderEvent {
  const recipientNoteHashInner = logFields[0]!
  const transferAmount = logFields[1]!.toBigInt()
  const noteRandomness = logFields[2]!
  const senderTpkMHash = logFields[3]!
  const l1BlockNumber = logFields[4]!.toBigInt()

  const { pubKey: senderPubKey, sig: ecdsaSig } = decodeCryptoBlob(
    logFields.slice(5, 5 + CRYPTO_FIELD_COUNT),
  )

  return {
    recipientNoteHashInner,
    transferAmount,
    noteRandomness,
    senderTpkMHash,
    l1BlockNumber,
    senderPubKey,
    ecdsaSig,
  }
}

/** @deprecated Use decodeSenderEventFromFields instead */
export const decodeSenderChangeFromFields = decodeSenderEventFromFields
