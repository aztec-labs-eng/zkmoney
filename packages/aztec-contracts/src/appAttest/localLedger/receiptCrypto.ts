// import { Ecdsa, EcdsaSignature } from "@aztec/foundation/crypto/ecdsa"
// import { Fr } from "@aztec/foundation/curves/bn254"
// import { sha256 } from "@aztec/foundation/crypto/sha256"
// import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
// import type { Fieldable } from "@aztec/foundation/serialize"

// const DOMAIN_SEPARATOR = Buffer.from("OBSIDION_RECEIPT_V0", "ascii")

// // ---------------------------------------------------------------------------
// // P256 mock signer
// // ---------------------------------------------------------------------------

// export interface P256Signer {
//   privateKey: Buffer // 32 bytes
//   publicKey: Buffer  // 64 bytes (x || y)
// }

// const ecdsa = new Ecdsa("secp256r1")

// export async function createMockP256Signer(): Promise<P256Signer> {
//   const privateKey = Fr.random().toBuffer()
//   const publicKey = await ecdsa.computePublicKey(privateKey)
//   return { privateKey, publicKey }
// }

// // ---------------------------------------------------------------------------
// // Key hashing helpers
// // ---------------------------------------------------------------------------

// export function computeSenderKeyHash(pubKey: Buffer): Promise<Fr> {
//   return poseidon2Hash(packBytesToFields(pubKey))
// }

// export function computeTpkMHash(...coords: Fieldable[]): Promise<Fr> {
//   return poseidon2Hash(coords)
// }

// export function computeUserId(tpkMHash: Fr, keyHash: Fr): Promise<Fr> {
//   return poseidon2Hash([tpkMHash, keyHash])
// }

// // ---------------------------------------------------------------------------
// // Payload construction
// // ---------------------------------------------------------------------------

// /**
//  * Build the canonical RECEIPT_PAYLOAD_V0 byte buffer.
//  *
//  * Layout:
//  *   "OBSIDION_RECEIPT_V0"           (19 bytes, ASCII domain separator)
//  *   || receipt_id.toBuffer()        (32 bytes)
//  *   || note_hash_inner.toBuffer()   (32 bytes)
//  *   || amount (u128 BE)             (16 bytes)
//  *   || recipient_user_id.toBuffer() (32 bytes)
//  *   || sender_tpk_m_hash.toBuffer() (32 bytes)
//  *   || sender_key_hash.toBuffer()   (32 bytes)
//  *
//  * Total: 195 bytes
//  */
// export function buildReceiptPayload(fields: {
//   receiptId: Fr
//   noteHashInner: Fr
//   amount: bigint
//   recipientUserId: Fr
//   senderTpkMHash: Fr
//   senderKeyHash: Fr
// }): Buffer {
//   const amountBuf = Buffer.alloc(16)
//   let remaining = fields.amount
//   for (let i = 15; i >= 0; i--) {
//     amountBuf[i] = Number(remaining & 0xffn)
//     remaining >>= 8n
//   }

//   return Buffer.concat([
//     DOMAIN_SEPARATOR,
//     fields.receiptId.toBuffer(),
//     fields.noteHashInner.toBuffer(),
//     amountBuf,
//     fields.recipientUserId.toBuffer(),
//     fields.senderTpkMHash.toBuffer(),
//     fields.senderKeyHash.toBuffer(),
//   ])
// }

// // ---------------------------------------------------------------------------
// // Signing (ECDSA secp256r1 / P256)
// // ---------------------------------------------------------------------------

// export async function signReceipt(
//   payload: Buffer,
//   privateKey: Buffer,
// ): Promise<EcdsaSignature> {
//   const hash = sha256(payload)
//   return ecdsa.constructSignature(hash, privateKey)
// }

// // ---------------------------------------------------------------------------
// // Verification
// // ---------------------------------------------------------------------------

// export async function verifyReceiptSignature(
//   payload: Buffer,
//   pubKey: Buffer,
//   sig: EcdsaSignature,
// ): Promise<boolean> {
//   const hash = sha256(payload)
//   return ecdsa.verifySignature(hash, pubKey, sig)
// }

// export async function verifySenderKeyHashConsistency(
//   pubKey: Buffer,
//   expectedHash: Fr,
// ): Promise<boolean> {
//   const computed = await computeSenderKeyHash(pubKey)
//   return computed.equals(expectedHash)
// }

// // ---------------------------------------------------------------------------
// // Serialization helpers
// // ---------------------------------------------------------------------------

// export function pubKeyToHex(pubKey: Buffer): string {
//   return pubKey.toString("hex")
// }

// export function pubKeyFromHex(hex: string): Buffer {
//   return Buffer.from(hex, "hex")
// }

// export function ecdsaSigToHex(sig: EcdsaSignature): string {
//   return sig.toBuffer().toString("hex")
// }

// export function ecdsaSigFromHex(hex: string): EcdsaSignature {
//   return EcdsaSignature.fromBuffer(Buffer.from(hex, "hex"))
// }

// // ---------------------------------------------------------------------------
// // Byte-safe Field packing (31 bytes per field to avoid modular reduction)
// // ---------------------------------------------------------------------------

// const BYTES_PER_FIELD = 31

// function packBytesToFields(bytes: Buffer): Fr[] {
//   const fields: Fr[] = []
//   for (let i = 0; i < bytes.length; i += BYTES_PER_FIELD) {
//     const chunk = bytes.subarray(i, Math.min(i + BYTES_PER_FIELD, bytes.length))
//     const padded = Buffer.alloc(32)
//     chunk.copy(padded, 32 - chunk.length)
//     fields.push(Fr.fromBuffer(padded))
//   }
//   return fields
// }

// function unpackFieldsToBytes(fields: Fr[], totalBytes: number): Buffer {
//   const result = Buffer.alloc(totalBytes)
//   let offset = 0
//   for (const field of fields) {
//     const buf = field.toBuffer()
//     const chunkLen = Math.min(BYTES_PER_FIELD, totalBytes - offset)
//     buf.copy(result, offset, 32 - chunkLen, 32)
//     offset += chunkLen
//   }
//   return result
// }

// // ---------------------------------------------------------------------------
// // Capsule encoding / decoding (Field-array transport)
// // ---------------------------------------------------------------------------

// // pubkey_x(32) + pubkey_y(32) + sig_r(32) + sig_s(32) + sig_v(1) = 129 bytes
// const CRYPTO_BLOB_LEN = 129
// const CRYPTO_FIELD_COUNT = Math.ceil(CRYPTO_BLOB_LEN / BYTES_PER_FIELD) // 5

// export interface DecodedReceiptEvent {
//   receiptId: Fr
//   noteHashInner: Fr
//   amount: bigint
//   recipientUserId: Fr
//   senderTpkMHash: Fr
//   senderPubKey: Buffer
//   ecdsaSig: EcdsaSignature
// }

// /**
//  * Encode a signed receipt into an array of 10 `Fr` fields for capsule transport.
//  *
//  * The P256 public key (64 bytes) and ECDSA signature (65 bytes) are packed into
//  * 5 fields at 31 bytes each to avoid BN254 modular reduction.
//  *
//  * Layout:
//  *   [0]    receiptId
//  *   [1]    noteHashInner
//  *   [2]    amount (as Fr)
//  *   [3]    recipientUserId
//  *   [4]    senderTpkMHash
//  *   [5..9] packed crypto blob (pubkey_x || pubkey_y || sig_r || sig_s || sig_v)
//  */
// export function encodeReceiptForCapsule(fields: {
//   receiptId: Fr
//   noteHashInner: Fr
//   amount: bigint
//   recipientUserId: Fr
//   senderTpkMHash: Fr
//   senderPubKey: Buffer
//   ecdsaSig: EcdsaSignature
// }): Fr[] {
//   const cryptoBlob = Buffer.concat([
//     fields.senderPubKey,   // 64 bytes
//     fields.ecdsaSig.r,     // 32 bytes
//     fields.ecdsaSig.s,     // 32 bytes
//     fields.ecdsaSig.v,     // 1 byte
//   ])

//   return [
//     fields.receiptId,
//     fields.noteHashInner,
//     new Fr(fields.amount),
//     fields.recipientUserId,
//     fields.senderTpkMHash,
//     ...packBytesToFields(cryptoBlob),
//   ]
// }

// /**
//  * Decode a receipt from a Field array (either raw capsule fields or decrypted
//  * private-event packed fields).
//  *
//  * The P256 public key and ECDSA signature are reconstructed from 5 packed
//  * fields written by {@link encodeReceiptForCapsule}.
//  */
// export function decodeReceiptFromFields(logFields: Fr[]): DecodedReceiptEvent {
//   const receiptId = logFields[0]!
//   const noteHashInner = logFields[1]!
//   const amount = logFields[2]!.toBigInt()
//   const recipientUserId = logFields[3]!
//   const senderTpkMHash = logFields[4]!

//   const cryptoFields = logFields.slice(5, 5 + CRYPTO_FIELD_COUNT)
//   const cryptoBlob = unpackFieldsToBytes(cryptoFields, CRYPTO_BLOB_LEN)

//   const senderPubKey = Buffer.from(cryptoBlob.subarray(0, 64))
//   const sigR = Buffer.from(cryptoBlob.subarray(64, 96))
//   const sigS = Buffer.from(cryptoBlob.subarray(96, 128))
//   const sigV = Buffer.from(cryptoBlob.subarray(128, 129))
//   const ecdsaSig = new EcdsaSignature(sigR, sigS, sigV)

//   return {
//     receiptId,
//     noteHashInner,
//     amount,
//     recipientUserId,
//     senderTpkMHash,
//     senderPubKey,
//     ecdsaSig,
//   }
// }
