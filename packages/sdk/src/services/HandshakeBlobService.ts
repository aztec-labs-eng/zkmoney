// HandshakeBlobService — the client half of the QR / link contact handshake's
// encrypted-blob mechanism.
//
// The sharer mints a fresh encrypted blob per share, uploading ONLY ciphertext
// (+ a deletion-key commitment) to the extended `paylinkStorage`. The QR / link
// carries the decryption key in its URL fragment; the deletion key stays on the
// device. A scanner fetches + decrypts the blob to learn the sharer's identity.
//
// Lives in `@obsidion/sdk` (not front-core) because it uses `@aztec/foundation`
// crypto primitives, an sdk-layer dependency. It reuses PaylinkService's
// *fragment-key plumbing* (base64url key in the URL fragment) but deliberately
// does NOT reuse its cipher mode — see the AEAD note below.

import { randomBytes } from "@aztec/foundation/crypto/random"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { gcm } from "@noble/ciphers/aes"
import { hkdf } from "@noble/hashes/hkdf"
import { sha256 as nobleSha256 } from "@noble/hashes/sha2"
import { Buffer } from "buffer"
import { z } from "zod"
import { PaylinkStorageClient } from "./paylink/PaylinkStorageClient.js"
import { isAddress } from "viem"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export const evmAddressSchema = z.string().refine(isAddress, {
  message: "Expected an Ethereum address",
})
export const aztecAddressSchema = z.string().refine(AztecAddress.isAddress, {
  message: "Expected an Aztec address",
})

/* -------------------------------------------------------------------------- */
/*  AEAD scheme — AES-256-GCM via @noble/ciphers                              */
/* -------------------------------------------------------------------------- */
//
// PaylinkService uses bare AES-128-CBC, which has NO integrity tag: a tampered
// ciphertext decrypts to attacker-influenced plaintext, which here would
// silently redirect the XMTP handle / address a scanner adds. The handshake
// therefore needs authenticated encryption, so we use a single audited AEAD:
//
//   AES-256-GCM (@noble/ciphers/aes)
//
//   1. The URL-fragment key `K` is 16 random bytes (the only secret in the
//      link). HKDF-SHA256 (@noble/hashes/hkdf, RFC 5869) expands it into a
//      32-byte AES-256-GCM key, domain-separated by a fixed `info` string.
//   2. nonce = 12 random bytes; sealed = AES-256-GCM(key, nonce, plaintext) —
//      `sealed` is the ciphertext with GCM's 16-byte auth tag appended.
//   3. blob = nonce ‖ sealed                       (uploaded, base64)
//
// On resolve, GCM verifies the auth tag and THROWS on any mismatch before
// returning plaintext, so a tampered blob, forged blob, or wrong key all fail
// closed with no partial payload. A fresh random key per blob means the nonce
// never repeats under a given key.
//
// We use @noble (already a direct sdk dependency) instead of hand-rolling
// HMAC/HKDF: noble is audited, pure-JS, and resolves under React Native's Metro
// bundler where Node `crypto` / WebCrypto is mocked out. `computeCommitment`
// keeps foundation's `sha256` so it matches the server's commitment hash
// byte-for-byte.

const GCM_KEY_SIZE = 32 // bytes — AES-256-GCM key (HKDF-expanded from the fragment key)
const GCM_NONCE_SIZE = 12 // bytes — standard GCM nonce
const GCM_TAG_SIZE = 16 // bytes — GCM auth tag (noble appends it to the ciphertext)

const FRAGMENT_KEY_SIZE = 16 // bytes — the secret carried in the URL fragment
const HANDLE_SIZE = 16 // bytes = 128 bits — server requires >=128-bit random handle
const DELETION_KEY_SIZE = 16 // bytes = 128 bits

const HKDF_INFO_AEAD = "handshake-blob:gcm" // domain separation for the AEAD key

/**
 * Derive the 32-byte AES-256-GCM key from the 16-byte URL-fragment key via
 * HKDF-SHA256 (RFC 5869), domain-separated by a fixed `info` string. Pure-JS
 * noble HKDF — works under RN/Metro where Node crypto is mocked out.
 */
function deriveAeadKey(fragmentKey: Buffer): Uint8Array {
  return hkdf(nobleSha256, fragmentKey, undefined, HKDF_INFO_AEAD, GCM_KEY_SIZE)
}

/* -------------------------------------------------------------------------- */
/*  Blob payload                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The decrypted handshake-blob payload. Self-contained identity: a scanner
 * learns everything it needs to add the sharer + connect back without the
 * gateway on the critical path.
 *
 * `version` couples the blob format version with the chain it targets so an
 * unknown/foreign version can be rejected (R2/R11). Optional address fields
 * support the v5 non-discoverable / web-fallback flavors without a format bump.
 */
export const handshakeBlobPayloadSchema = z.object({
  /** `{format}:{chain}`, e.g. "1.0:testnet". Unknown version → reject. */
  version: z.string().min(1),
  /** The sharer's XMTP handle (inbox id / address) — the connect-back target. */
  xmtpHandle: evmAddressSchema,
  /** Per-share UUID the connect-back echoes back for local matching. */
  uuid: z.string().min(1),
  /** Optional L1 stealth address (web-fallback deposit target — v5). */
  stealthAddress: evmAddressSchema.optional(),
  /** Optional L2 (Aztec) address for direct display / payment. */
  l2Address: aztecAddressSchema.optional(),
  /** Optional mint time (epoch ms) for staleness display. */
  time: z.number().optional(),
})

export type HandshakeBlobPayload = z.infer<typeof handshakeBlobPayloadSchema>

/** What `create()` returns: the link parts + the device-held secrets. */
export interface CreatedBlob {
  /** >=128-bit random handle — the blob's public id (goes in the link path). */
  handle: string
  /** base64url-encoded fragment key — goes in the link `#` fragment. */
  key: string
  /** Raw deletion-key hex — kept on the device, presented to revoke the blob. */
  deletionKey: string
}

export interface HandshakeBlobServiceOptions {
  /** Injectable for tests; defaults to a fresh client. */
  storageClient?: PaylinkStorageClient
  /** Override base URL (only used to build a default client). */
  paylinkStorageUrl?: string
}

/* -------------------------------------------------------------------------- */
/*  base64url helpers (RN Buffer polyfill lacks "base64url" encoding)         */
/* -------------------------------------------------------------------------- */

function toBase64Url(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(b64url: string): string {
  let s = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (s.length % 4) s += "="
  return s
}

/* -------------------------------------------------------------------------- */
/*  Service                                                                   */
/* -------------------------------------------------------------------------- */

export class HandshakeBlobService {
  private storageClient: PaylinkStorageClient

  /**
   * @param options.storageClient - Injectable for tests; defaults to a fresh client.
   * @param options.paylinkStorageUrl - Override base URL (only used to build a default client).
   */
  constructor({ storageClient, paylinkStorageUrl }: HandshakeBlobServiceOptions = {}) {
    this.storageClient = storageClient ?? new PaylinkStorageClient(paylinkStorageUrl)
  }

  /**
   * Mint a fresh blob for one share: generate a fragment key + handle +
   * deletion key, encrypt the payload (AES-256-GCM), compute the
   * deletion-key commitment, and upload ciphertext + commitment.
   *
   * @returns `{ handle, key, deletionKey }` — `handle` + `key` build the link;
   *   `deletionKey` is kept locally (see `IssuedBlobStorage`).
   */
  async create(payload: HandshakeBlobPayload, ttlMs?: number): Promise<CreatedBlob> {
    const fragmentKey = randomBytes(FRAGMENT_KEY_SIZE)
    const handle = randomBytes(HANDLE_SIZE).toString("hex")
    const deletionKey = randomBytes(DELETION_KEY_SIZE).toString("hex")

    const blob = await HandshakeBlobService.encrypt(payload, fragmentKey)
    const commitment = HandshakeBlobService.computeCommitment(deletionKey, handle)

    await this.storageClient.storeBlob({
      handle,
      encryptedData: blob.toString("base64"),
      commitment,
      ttlMs,
    })

    const key = toBase64Url(fragmentKey.toString("base64"))

    return { handle, key, deletionKey }
  }

  /**
   * Fetch + decrypt a blob. Throws (clean reject, no partial payload) on a
   * missing blob, a tampered/forged blob (MAC failure), or a wrong key.
   *
   * @param handle - The blob handle (from the link path).
   * @param key - The base64url fragment key (from the link `#` fragment).
   */
  async resolve(handle: string, key: string): Promise<HandshakeBlobPayload> {
    const fragmentKey = Buffer.from(fromBase64Url(key), "base64")
    const blobB64 = await this.storageClient.fetchBlob(handle)
    const blob = Buffer.from(blobB64, "base64")
    return HandshakeBlobService.decrypt(blob, fragmentKey)
  }

  /**
   * Revoke a blob by presenting the deletion key. Idempotent on the server
   * (already-gone → success); throws on a bad proof (403) or transient error.
   */
  async delete(handle: string, deletionKey: string): Promise<void> {
    await this.storageClient.deleteBlob(handle, deletionKey)
  }

  /**
   * `commitment = SHA-256(deletionKey ‖ handle)` over RAW bytes
   * (`Buffer.from(hex,"hex")`), hex-encoded. MUST match the server's scheme
   * (`packages/backend/paylinkStorage`) byte-for-byte — the server recomputes
   * this and compares constant-time on DELETE.
   */
  static computeCommitment(deletionKeyHex: string, handleHex: string): string {
    const preimage = Buffer.concat([
      Buffer.from(deletionKeyHex, "hex"),
      Buffer.from(handleHex, "hex"),
    ])
    return sha256(preimage).toString("hex")
  }

  /** AES-256-GCM seal. Output layout: `nonce ‖ ciphertext ‖ tag`. */
  static async encrypt(payload: HandshakeBlobPayload, fragmentKey: Buffer): Promise<Buffer> {
    const aeadKey = deriveAeadKey(fragmentKey)
    const nonce = randomBytes(GCM_NONCE_SIZE)
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8")
    // noble GCM returns `ciphertext ‖ tag`.
    const sealed = gcm(aeadKey, nonce).encrypt(plaintext)
    return Buffer.concat([nonce, Buffer.from(sealed)])
  }

  /**
   * Verify-then-decrypt via AES-256-GCM. GCM checks the auth tag and throws on
   * any mismatch before returning plaintext. Fails closed: a tampered blob,
   * forged blob, or wrong key all throw with no partial payload.
   */
  static async decrypt(blob: Buffer, fragmentKey: Buffer): Promise<HandshakeBlobPayload> {
    // Must hold at least the nonce + the GCM auth tag.
    if (blob.length < GCM_NONCE_SIZE + GCM_TAG_SIZE) {
      throw new Error("Handshake blob too short")
    }

    const aeadKey = deriveAeadKey(fragmentKey)
    const nonce = blob.subarray(0, GCM_NONCE_SIZE)
    const sealed = blob.subarray(GCM_NONCE_SIZE)

    let decrypted: Uint8Array
    try {
      decrypted = gcm(aeadKey, nonce).decrypt(sealed)
    } catch {
      // GCM auth failed — tampered, forged, or wrong key. Reject before
      // producing any plaintext (fail closed).
      throw new Error("Handshake blob authentication failed")
    }

    const json = Buffer.from(decrypted).toString("utf8")

    // GCM proves the bytes weren't tampered, but NOT that the plaintext is a
    // well-formed payload. Validate the decrypted JSON through the schema and
    // fail closed on any violation (empty required fields, missing keys,
    // malformed JSON) with the SAME opaque reject — no partial payload escapes.
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      throw new Error("Handshake blob authentication failed")
    }
    const result = handshakeBlobPayloadSchema.safeParse(parsed)
    if (!result.success) {
      throw new Error("Handshake blob authentication failed")
    }
    return result.data
  }
}
