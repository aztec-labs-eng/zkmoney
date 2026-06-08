// HandshakeBlobService — the client half of the QR / link contact handshake's
// encrypted-blob mechanism (plan: docs/plans/2026-06-05-001-feat-qr-contact-handshake-plan.md,
// Unit 4).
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

import { Aes128 } from "@aztec/foundation/crypto/aes128"
import { randomBytes } from "@aztec/foundation/crypto/random"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { Buffer } from "buffer"
import { z } from "zod"
import { PaylinkStorageClient } from "./paylink/PaylinkStorageClient.js"

/* -------------------------------------------------------------------------- */
/*  AEAD scheme (P0 — authenticated encryption, fails closed)                 */
/* -------------------------------------------------------------------------- */
//
// PaylinkService uses bare AES-128-CBC, which has NO integrity tag: a tampered
// ciphertext decrypts to attacker-influenced plaintext, which here would
// silently redirect the XMTP handle / address a scanner adds. That is
// unacceptable for the handshake, so we build an authenticated scheme:
//
//   ENCRYPT-THEN-MAC = AES-128-CBC ⊕ HMAC-SHA256
//
//   1. The URL-fragment key `K` is 16 random bytes (the only secret in the
//      link). From it we derive two independent sub-keys via HKDF-SHA256
//      (RFC 5869, extract+expand) so the encryption key and the MAC key never
//      coincide:
//        encKey = HKDF(K, info="handshake-blob:enc")[0..16]   (AES-128 key)
//        macKey = HKDF(K, info="handshake-blob:mac")[0..32]   (HMAC-SHA256 key)
//   2. iv = 16 random bytes; ct = AES-128-CBC(encKey, iv, plaintext)
//   3. tag = HMAC-SHA256(macKey, iv ‖ ct)        (encrypt-then-MAC)
//   4. blob = iv ‖ ct ‖ tag                       (uploaded, base64)
//
// On resolve we recompute the tag over the received `iv ‖ ct` and compare it
// CONSTANT-TIME against the trailing 32 bytes BEFORE decrypting. Any single
// flipped bit anywhere in the blob fails the MAC check and the whole operation
// rejects with NO partial plaintext — the integrity guarantee CBC alone does
// not give.
//
// HMAC and HKDF are built on `@aztec/foundation`'s `sha256(Buffer): Buffer`
// because foundation ships no HMAC primitive, and Node `crypto` / WebCrypto is
// mocked out under React Native's Metro bundler. `sha256` here is the standard
// (untruncated) SHA-256, matching the server's commitment hash byte-for-byte.

const SHA256_BLOCK_SIZE = 64 // bytes — SHA-256 internal block size (HMAC pad width)
const SHA256_OUTPUT_SIZE = 32 // bytes
const AES_KEY_SIZE = 16 // bytes — AES-128
const AES_BLOCK_SIZE = 16 // bytes — CBC operates on 16-byte blocks
const IV_SIZE = 16 // bytes
const MAC_SIZE = SHA256_OUTPUT_SIZE // bytes — HMAC-SHA256 tag

const FRAGMENT_KEY_SIZE = 16 // bytes — the secret carried in the URL fragment
const HANDLE_SIZE = 16 // bytes = 128 bits — server requires >=128-bit random handle
const DELETION_KEY_SIZE = 16 // bytes = 128 bits

const HKDF_INFO_ENC = "handshake-blob:enc"
const HKDF_INFO_MAC = "handshake-blob:mac"

/** HMAC-SHA256 over `message` keyed by `key`, built from foundation's `sha256`. */
function hmacSha256(key: Buffer, message: Buffer): Buffer {
  // RFC 2104: if key longer than block, hash it first; then zero-pad to block.
  let blockKey = key
  if (blockKey.length > SHA256_BLOCK_SIZE) {
    blockKey = sha256(blockKey)
  }
  const paddedKey = Buffer.alloc(SHA256_BLOCK_SIZE) // zero-padded
  blockKey.copy(paddedKey)

  const oKeyPad = Buffer.alloc(SHA256_BLOCK_SIZE)
  const iKeyPad = Buffer.alloc(SHA256_BLOCK_SIZE)
  for (let i = 0; i < SHA256_BLOCK_SIZE; i++) {
    oKeyPad[i] = paddedKey[i]! ^ 0x5c
    iKeyPad[i] = paddedKey[i]! ^ 0x36
  }

  const inner = sha256(Buffer.concat([iKeyPad, message]))
  return sha256(Buffer.concat([oKeyPad, inner]))
}

/**
 * HKDF-SHA256 (RFC 5869) extract+expand → `length` bytes of output keying
 * material. We use a fixed empty salt (the input key is already uniformly
 * random) and a per-purpose `info` string for domain separation.
 */
function hkdfSha256(ikm: Buffer, info: string, length: number): Buffer {
  // Extract: PRK = HMAC(salt=0x00*32, IKM)
  const salt = Buffer.alloc(SHA256_OUTPUT_SIZE)
  const prk = hmacSha256(salt, ikm)

  // Expand: T(1) = HMAC(PRK, info ‖ 0x01), ...
  const infoBuf = Buffer.from(info, "utf8")
  const blocks: Buffer[] = []
  let prev = Buffer.alloc(0)
  let generated = 0
  let counter = 1
  while (generated < length) {
    prev = hmacSha256(prk, Buffer.concat([prev, infoBuf, Buffer.from([counter])]))
    blocks.push(prev)
    generated += prev.length
    counter++
  }
  return Buffer.concat(blocks).subarray(0, length)
}

/** Constant-time equality for two equal-length buffers (length-leaking only). */
function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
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
  xmtpHandle: z.string().min(1),
  /** Per-share UUID the connect-back echoes back for local matching. */
  uuid: z.string().min(1),
  /** Optional L1 stealth address (web-fallback deposit target — v5). */
  stealthAddress: z.string().optional(),
  /** Optional L2 (Aztec) address for direct display / payment. */
  l2Address: z.string().optional(),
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
   * deletion key, encrypt the payload (encrypt-then-MAC), compute the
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

  /** Encrypt-then-MAC. Output layout: `iv ‖ ciphertext ‖ tag`. */
  static async encrypt(payload: HandshakeBlobPayload, fragmentKey: Buffer): Promise<Buffer> {
    const encKey = hkdfSha256(fragmentKey, HKDF_INFO_ENC, AES_KEY_SIZE)
    const macKey = hkdfSha256(fragmentKey, HKDF_INFO_MAC, SHA256_OUTPUT_SIZE)

    const aes = new Aes128()
    const iv = randomBytes(IV_SIZE)
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8")
    const ciphertext = await aes.encryptBufferCBC(plaintext, iv, encKey)

    const macInput = Buffer.concat([iv, ciphertext])
    const tag = hmacSha256(macKey, macInput)

    return Buffer.concat([iv, ciphertext, tag])
  }

  /**
   * Verify-then-decrypt. Recomputes the MAC over `iv ‖ ciphertext` and compares
   * constant-time against the trailing tag BEFORE decrypting. Fails closed: a
   * tampered blob, forged blob, or wrong key all throw with no partial payload.
   */
  static async decrypt(blob: Buffer, fragmentKey: Buffer): Promise<HandshakeBlobPayload> {
    // Require at least one full AES block of ciphertext between the IV and the
    // MAC tag so a zero-length ciphertext region can never reach the CBC
    // primitive (a MAC-valid IV+tag with no body would otherwise slip through).
    if (blob.length < IV_SIZE + AES_BLOCK_SIZE + MAC_SIZE) {
      throw new Error("Handshake blob too short")
    }

    const encKey = hkdfSha256(fragmentKey, HKDF_INFO_ENC, AES_KEY_SIZE)
    const macKey = hkdfSha256(fragmentKey, HKDF_INFO_MAC, SHA256_OUTPUT_SIZE)

    // Wrap with Buffer.from() — Hermes subarray returns Uint8Array which
    // bb-rn.js's AES rejects (mirrors PaylinkService's decrypt).
    const iv = Buffer.from(blob.subarray(0, IV_SIZE))
    const ciphertext = Buffer.from(blob.subarray(IV_SIZE, blob.length - MAC_SIZE))
    const tag = Buffer.from(blob.subarray(blob.length - MAC_SIZE))

    const expectedTag = hmacSha256(macKey, Buffer.concat([iv, ciphertext]))
    if (!constantTimeEqual(tag, expectedTag)) {
      // Integrity check FAILED — tampered, forged, or wrong key. Reject before
      // touching the cipher so no attacker-influenced plaintext is produced.
      throw new Error("Handshake blob authentication failed")
    }

    const aes = new Aes128()
    const decrypted = await aes.decryptBufferCBC(ciphertext, iv, encKey)
    const json = Buffer.from(decrypted).toString("utf8")

    // The MAC proves the bytes weren't tampered in transit, but NOT that the
    // plaintext is a well-formed payload. Validate the decrypted JSON through
    // the schema and fail closed on any violation (empty required fields,
    // missing keys, malformed JSON) with the SAME opaque reject as a MAC
    // failure — no partial payload escapes.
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
