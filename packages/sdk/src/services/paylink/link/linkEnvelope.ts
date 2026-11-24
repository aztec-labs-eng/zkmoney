// A link's log payload with no Aztec types: the envelope's layout, its cipher and its signature check,
// over plain bytes. linkPayloads seals and opens it as fields; a reader with no Aztec client (the
// donation card) opens it straight from a node's JSON.

import { ctr } from "@noble/ciphers/aes"
import { ed25519 } from "@noble/curves/ed25519"
import { hkdf } from "@noble/hashes/hkdf"
import { sha256 } from "@noble/hashes/sha2"
import { LINK_SEED_BYTES, type LinkKind } from "./linkFragment.js"

// Bump to change the envelope; it is in the cipher key and the signed message.
const ENVELOPE_VERSION = 1
const CIPHER_INFO = new TextEncoder().encode("zk.money link cipher")
const SIGNATURE_DOMAIN = new TextEncoder().encode("zk.money link")

// `announce` takes PRIVATE_LOG_CIPHERTEXT_LEN fields, each holding 31 bytes of the envelope:
// nonce ‖ AES-256-CTR(length ‖ public key ‖ signature ‖ data ‖ zero padding).
export const LOG_FIELDS = 15
export const CHUNK_BYTES = 31
export const ENVELOPE_BYTES = LOG_FIELDS * CHUNK_BYTES
export const NONCE_BYTES = 12
export const LENGTH_BYTES = 2
export const PUBLIC_KEY_BYTES = 32
const SIGNATURE_BYTES = 64
export const DATA_OFFSET = LENGTH_BYTES + PUBLIC_KEY_BYTES + SIGNATURE_BYTES
export const MAX_LINK_PAYLOAD_BYTES = ENVELOPE_BYTES - NONCE_BYTES - DATA_OFFSET

export function linkCipher(kind: LinkKind, seed: Uint8Array, nonce: Uint8Array) {
  const info = Uint8Array.from([...CIPHER_INFO, ENVELOPE_VERSION, kind])
  const key = hkdf(sha256, seed, undefined, info, 32)
  // A 32-bit block counter after the nonce.
  const counter = new Uint8Array(16)
  counter.set(nonce)
  return ctr(key, counter)
}

export function linkSignedMessage(kind: LinkKind, data: Uint8Array): Uint8Array {
  return Uint8Array.from([...SIGNATURE_DOMAIN, ENVELOPE_VERSION, kind, ...data])
}

const equalBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i])

/**
 * The data a log payload holds, from its fields as 32-byte big-endian words, or undefined unless it
 * was sealed under `seed` and signed by the key that seed is the hash of. Nothing of `data` is read
 * before the signature checks.
 */
export function openLinkEnvelope(
  kind: LinkKind,
  seed: Uint8Array,
  words: Uint8Array[],
): Uint8Array | undefined {
  if (words.length < LOG_FIELDS) return undefined
  const chunks = words.slice(0, LOG_FIELDS)
  if (chunks.some((word) => word.length !== CHUNK_BYTES + 1 || word[0] !== 0)) return undefined
  const envelope = new Uint8Array(ENVELOPE_BYTES)
  chunks.forEach((word, i) => envelope.set(word.subarray(1), i * CHUNK_BYTES))
  const nonce = envelope.subarray(0, NONCE_BYTES)
  const plain = linkCipher(kind, seed, nonce).decrypt(envelope.subarray(NONCE_BYTES))
  const length = new DataView(plain.buffer, plain.byteOffset).getUint16(0)
  if (length > MAX_LINK_PAYLOAD_BYTES) return undefined
  if (plain.subarray(DATA_OFFSET + length).some((b) => b !== 0)) return undefined
  const publicKey = plain.subarray(LENGTH_BYTES, LENGTH_BYTES + PUBLIC_KEY_BYTES)
  if (!equalBytes(sha256(publicKey).subarray(0, LINK_SEED_BYTES), seed)) return undefined
  const signature = plain.subarray(LENGTH_BYTES + PUBLIC_KEY_BYTES, DATA_OFFSET)
  const data = plain.subarray(DATA_OFFSET, DATA_OFFSET + length)
  try {
    if (!ed25519.verify(signature, linkSignedMessage(kind, data), publicKey)) return undefined
  } catch {
    return undefined
  }
  return new Uint8Array(data)
}
