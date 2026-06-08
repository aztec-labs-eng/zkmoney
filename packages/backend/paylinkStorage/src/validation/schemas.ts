import { z } from "zod"

// TODO: Review what le bot has written

/**
 * Hash validation schema
 * Hash is SHA-256 truncated to 14 bytes (112 bits), encoded as hex string
 * This results in exactly 28 hex characters
 */
const HASH_HEX_LENGTH = 28 // 14 bytes * 2 hex chars per byte
const HEX_REGEX = /^[0-9a-f]+$/i

export const hashSchema = z
  .string()
  .length(HASH_HEX_LENGTH, `Hash must be exactly ${HASH_HEX_LENGTH} hex characters`)
  .regex(HEX_REGEX, "Hash must only contain hexadecimal characters (0-9, a-f)")
  .transform((val) => val.toLowerCase()) // Normalize to lowercase

/**
 * Encrypted data validation schema
 * Encrypted data is Base64 encoded and must contain:
 * - IV (16 bytes) + ciphertext (variable length)
 * Minimum size: 16 bytes IV = 24 base64 characters (with padding)
 */
const BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/
const MIN_ENCRYPTED_SIZE = 24 // Minimum base64 chars for 16-byte IV

export const encryptedDataSchema = z
  .string()
  .min(
    MIN_ENCRYPTED_SIZE,
    `Encrypted data must be at least ${MIN_ENCRYPTED_SIZE} base64 characters`,
  )
  .max(1000000, "Encrypted data exceeds maximum size of 1MB") // 1MB limit (arbitrary)
  .regex(BASE64_REGEX, "Encrypted data must be valid base64 string")
  .refine(
    (val) => {
      // Validate base64 length is multiple of 4 (with padding)
      return val.length % 4 === 0
    },
    { message: "Encrypted data has invalid base64 padding" },
  )
  .refine(
    (val) => {
      // Try to decode to verify it's valid base64
      try {
        const decoded = Buffer.from(val, "base64")
        // Must have at least 16 bytes for IV + some ciphertext
        return decoded.length >= 17
      } catch {
        return false
      }
    },
    { message: "Encrypted data cannot be decoded as valid base64 or is too short" },
  )

/**
 * Store paylink request body schema
 */
export const storePaylinkSchema = z.object({
  hash: hashSchema,
  encryptedData: encryptedDataSchema,
})

/**
 * Get paylink params schema
 */
export const getPaylinkParamsSchema = z.object({
  hash: hashSchema,
})

/* -------------------------------------------------------------------------- */
/*  Handshake blob schemas (QR / link contact handshake — Unit 1)             */
/* -------------------------------------------------------------------------- */

/**
 * Handle validation schema.
 *
 * Unlike the legacy paylink `hash` (a 28-hex truncated content-hash, which is
 * predictable / enumerable), a handshake-blob handle must be a fresh,
 * >=128-bit cryptographically-random value so blobs can't be enumerated. We
 * encode it as hex and require a generous range (16 bytes = 32 hex chars
 * minimum, up to 64 bytes = 128 hex) so the client can pick its own entropy
 * budget without the server pinning an exact length.
 */
const HANDLE_MIN_HEX_LENGTH = 32 // 16 bytes = 128 bits (floor)
const HANDLE_MAX_HEX_LENGTH = 128 // 64 bytes (generous ceiling)

export const handleSchema = z
  .string()
  .min(HANDLE_MIN_HEX_LENGTH, `Handle must be at least ${HANDLE_MIN_HEX_LENGTH} hex characters`)
  .max(HANDLE_MAX_HEX_LENGTH, `Handle must be at most ${HANDLE_MAX_HEX_LENGTH} hex characters`)
  .regex(HEX_REGEX, "Handle must only contain hexadecimal characters (0-9, a-f)")
  .transform((val) => val.toLowerCase())

/**
 * Deletion-key commitment schema.
 *
 * `commitment = SHA-256(deletionKey || handle)`, hex-encoded => exactly 64 hex
 * characters. The server stores only this commitment; it never sees the
 * deletion key until a DELETE presents it (and even then only verifies, never
 * persists, it).
 */
const COMMITMENT_HEX_LENGTH = 64 // SHA-256 = 32 bytes

export const commitmentSchema = z
  .string()
  .length(COMMITMENT_HEX_LENGTH, `Commitment must be exactly ${COMMITMENT_HEX_LENGTH} hex characters`)
  .regex(HEX_REGEX, "Commitment must only contain hexadecimal characters (0-9, a-f)")
  .transform((val) => val.toLowerCase())

/**
 * Deletion-key schema (presented on DELETE only).
 *
 * The raw deletion key the client generated at mint time. The server hashes it
 * with the handle and compares constant-time against the stored commitment. We
 * accept hex of a sane length; the actual entropy is the client's concern.
 */
const DELETION_KEY_MIN_HEX_LENGTH = 32 // 16 bytes = 128 bits (floor)
const DELETION_KEY_MAX_HEX_LENGTH = 128

export const deletionKeySchema = z
  .string()
  .min(
    DELETION_KEY_MIN_HEX_LENGTH,
    `Deletion key must be at least ${DELETION_KEY_MIN_HEX_LENGTH} hex characters`,
  )
  .max(
    DELETION_KEY_MAX_HEX_LENGTH,
    `Deletion key must be at most ${DELETION_KEY_MAX_HEX_LENGTH} hex characters`,
  )
  .regex(HEX_REGEX, "Deletion key must only contain hexadecimal characters (0-9, a-f)")
  .transform((val) => val.toLowerCase())

/**
 * Device-id schema (per-device store-spam cap).
 *
 * An opaque client-supplied identifier used to cap outstanding blobs per
 * device (the coarse 100/15min IP limit is insufficient). Bounded, alphanumeric
 * + a few separators; never interpreted beyond cap bookkeeping.
 */
export const deviceIdSchema = z
  .string()
  .min(8, "Device id must be at least 8 characters")
  .max(128, "Device id must be at most 128 characters")
  .regex(/^[A-Za-z0-9._-]+$/, "Device id must be alphanumeric (with . _ - allowed)")

/**
 * Store handshake-blob request body schema.
 *
 * The server stores only ciphertext + handle + deletion-key commitment (+ TTL
 * metadata it derives itself). It never sees the decryption key (URL fragment)
 * or the plaintext. `ttlMs` is an optional client hint, clamped server-side.
 */
export const storeBlobSchema = z.object({
  handle: handleSchema,
  encryptedData: encryptedDataSchema,
  commitment: commitmentSchema,
  deviceId: deviceIdSchema,
  ttlMs: z.number().int().positive().optional(),
})

/**
 * Get handshake-blob params schema.
 */
export const getBlobParamsSchema = z.object({
  handle: handleSchema,
})

/**
 * Delete handshake-blob request schema.
 *
 * `handle` comes from the route param; `deletionKey` from the body. Binding the
 * commitment to the handle (`H(deletionKey || handle)`) means a captured
 * delete-proof can't be replayed against a different blob re-uploaded under the
 * same handle.
 */
export const deleteBlobParamsSchema = z.object({
  handle: handleSchema,
})

export const deleteBlobBodySchema = z.object({
  deletionKey: deletionKeySchema,
})

/**
 * Type exports
 */
export type StorePaylinkRequest = z.infer<typeof storePaylinkSchema>
export type GetPaylinkParams = z.infer<typeof getPaylinkParamsSchema>
export type StoreBlobRequest = z.infer<typeof storeBlobSchema>
export type GetBlobParams = z.infer<typeof getBlobParamsSchema>
export type DeleteBlobParams = z.infer<typeof deleteBlobParamsSchema>
export type DeleteBlobBody = z.infer<typeof deleteBlobBodySchema>
