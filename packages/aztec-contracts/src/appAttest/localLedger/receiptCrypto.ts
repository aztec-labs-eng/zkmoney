import { Ecdsa, EcdsaSignature } from "@aztec/foundation/crypto/ecdsa"
import { Fr } from "@aztec/foundation/curves/bn254"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { Fieldable } from "@aztec/foundation/serialize"

const DOMAIN_SEPARATOR = Buffer.from("OBSIDION_RECEIPT_V2", "ascii")
const CHANGE_DOMAIN = Buffer.from("OBSIDION_CHANGE_V1", "ascii")

// ---------------------------------------------------------------------------
// P256 mock signer
// ---------------------------------------------------------------------------

export interface P256Signer {
  privateKey: Buffer // 32 bytes
  publicKey: Buffer  // 64 bytes (x || y)
}

const ecdsa = new Ecdsa("secp256r1")

export async function createMockP256Signer(): Promise<P256Signer> {
  const privateKey = Fr.random().toBuffer()
  const publicKey = await ecdsa.computePublicKey(privateKey)
  return { privateKey, publicKey }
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
 * Build the canonical RECEIPT_PAYLOAD_V2 byte buffer.
 *
 * Layout:
 *   "OBSIDION_RECEIPT_V2"           (19 bytes, ASCII domain separator)
 *   || note_hash_inner.toBuffer()   (32 bytes)
 *   || amount (u128 BE)             (16 bytes)
 *   || recipient_user_id.toBuffer() (32 bytes)
 *   || sender_tpk_m_hash.toBuffer() (32 bytes)
 *   || sender_key_hash.toBuffer()   (32 bytes)
 *   || l1_block_number (u64 BE)     (8 bytes)
 *
 * Total: 171 bytes
 */
export function buildReceiptPayload(fields: {
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  senderTpkMHash: Fr
  senderKeyHash: Fr
  l1BlockNumber: bigint
}): Buffer {
  return Buffer.concat([
    DOMAIN_SEPARATOR,
    fields.noteHashInner.toBuffer(),
    u128be(fields.amount),
    fields.recipientUserId.toBuffer(),
    fields.senderTpkMHash.toBuffer(),
    fields.senderKeyHash.toBuffer(),
    u64be(fields.l1BlockNumber),
  ])
}

// ---------------------------------------------------------------------------
// Signing (ECDSA secp256r1 / P256)
// ---------------------------------------------------------------------------

export async function signReceipt(
  payload: Buffer,
  privateKey: Buffer,
): Promise<EcdsaSignature> {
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

export interface DecodedReceiptEvent {
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  senderTpkMHash: Fr
  l1BlockNumber: bigint
  senderPubKey: Buffer
  ecdsaSig: EcdsaSignature
}

/**
 * Encode a signed receipt into an array of 10 `Fr` fields for capsule transport.
 *
 * The P256 public key (64 bytes) and ECDSA signature (65 bytes) are packed into
 * 5 fields at 31 bytes each to avoid BN254 modular reduction.
 *
 * Layout:
 *   [0]    noteHashInner
 *   [1]    amount (as Fr)
 *   [2]    recipientUserId
 *   [3]    senderTpkMHash
 *   [4]    l1BlockNumber (as Fr)
 *   [5..9] packed crypto blob (pubkey_x || pubkey_y || sig_r || sig_s || sig_v)
 */
export function encodeReceiptForCapsule(fields: {
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  senderTpkMHash: Fr
  l1BlockNumber: bigint
  senderPubKey: Buffer
  ecdsaSig: EcdsaSignature
}): Fr[] {
  const cryptoBlob = Buffer.concat([
    fields.senderPubKey,   // 64 bytes
    fields.ecdsaSig.r,     // 32 bytes
    fields.ecdsaSig.s,     // 32 bytes
    fields.ecdsaSig.v,     // 1 byte
  ])

  return [
    fields.noteHashInner,
    new Fr(fields.amount),
    fields.recipientUserId,
    fields.senderTpkMHash,
    new Fr(fields.l1BlockNumber),
    ...packBytesToFields(cryptoBlob),
  ]
}

/**
 * Decode a receipt from a Field array (either raw capsule fields or decrypted
 * private-event packed fields).
 *
 * The P256 public key and ECDSA signature are reconstructed from 5 packed
 * fields written by {@link encodeReceiptForCapsule}.
 */
export function decodeReceiptFromFields(logFields: Fr[]): DecodedReceiptEvent {
  const noteHashInner = logFields[0]!
  const amount = logFields[1]!.toBigInt()
  const recipientUserId = logFields[2]!
  const senderTpkMHash = logFields[3]!
  const l1BlockNumber = logFields[4]!.toBigInt()

  const cryptoFields = logFields.slice(5, 5 + CRYPTO_FIELD_COUNT)
  const cryptoBlob = unpackFieldsToBytes(cryptoFields, CRYPTO_BLOB_LEN)

  const senderPubKey = Buffer.from(cryptoBlob.subarray(0, 64))
  const sigR = Buffer.from(cryptoBlob.subarray(64, 96))
  const sigS = Buffer.from(cryptoBlob.subarray(96, 128))
  const sigV = Buffer.from(cryptoBlob.subarray(128, 129))
  const ecdsaSig = new EcdsaSignature(sigR, sigS, sigV)

  return {
    noteHashInner,
    amount,
    recipientUserId,
    senderTpkMHash,
    l1BlockNumber,
    senderPubKey,
    ecdsaSig,
  }
}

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

export interface DecodedSenderChangeEvent {
  recipientNoteHashInner: Fr
  transferAmount: bigint
  noteRandomness: Fr
  senderTpkMHash: Fr
  l1BlockNumber: bigint
  senderPubKey: Buffer
  ecdsaSig: EcdsaSignature
}

/**
 * Encode a signed sender-change event into 10 `Fr` fields for capsule transport.
 *
 * Layout:
 *   [0] recipientNoteHashInner
 *   [1] transferAmount (as Fr)
 *   [2] noteRandomness
 *   [3] senderTpkMHash
 *   [4] l1BlockNumber (as Fr)
 *   [5..9] packed crypto blob (pubkey 64 || sig 65)
 */
export function encodeSenderChangeForCapsule(fields: {
  recipientNoteHashInner: Fr
  transferAmount: bigint
  noteRandomness: Fr
  senderTpkMHash: Fr
  l1BlockNumber: bigint
  senderPubKey: Buffer
  ecdsaSig: EcdsaSignature
}): Fr[] {
  const cryptoBlob = Buffer.concat([
    fields.senderPubKey,
    fields.ecdsaSig.r,
    fields.ecdsaSig.s,
    fields.ecdsaSig.v,
  ])

  return [
    fields.recipientNoteHashInner,
    new Fr(fields.transferAmount),
    fields.noteRandomness,
    fields.senderTpkMHash,
    new Fr(fields.l1BlockNumber),
    ...packBytesToFields(cryptoBlob),
  ]
}

/**
 * Decode a sender-change event from a Field array (capsule or decrypted event).
 */
export function decodeSenderChangeFromFields(logFields: Fr[]): DecodedSenderChangeEvent {
  const recipientNoteHashInner = logFields[0]!
  const transferAmount = logFields[1]!.toBigInt()
  const noteRandomness = logFields[2]!
  const senderTpkMHash = logFields[3]!
  const l1BlockNumber = logFields[4]!.toBigInt()

  const cryptoFields = logFields.slice(5, 5 + CRYPTO_FIELD_COUNT)
  const cryptoBlob = unpackFieldsToBytes(cryptoFields, CRYPTO_BLOB_LEN)

  const senderPubKey = Buffer.from(cryptoBlob.subarray(0, 64))
  const sigR = Buffer.from(cryptoBlob.subarray(64, 96))
  const sigS = Buffer.from(cryptoBlob.subarray(96, 128))
  const sigV = Buffer.from(cryptoBlob.subarray(128, 129))
  const ecdsaSig = new EcdsaSignature(sigR, sigS, sigV)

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
