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

/**
 * Type exports
 */
export type StorePaylinkRequest = z.infer<typeof storePaylinkSchema>
export type GetPaylinkParams = z.infer<typeof getPaylinkParamsSchema>
