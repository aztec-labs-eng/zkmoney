import { z } from "zod"
import { VERSION_REGEX } from "../appAttest/constants.js"

// ── Shared primitives ───────────────────────────────────────────────────────

// Lowercase-hex-only per §C.2: "MUST be validated by the server to match
// [0-9a-f]{64}"; client is required to lowercase before sending. Do NOT
// silently lowercase here — reject uppercase with 400 so any canonicalization
// divergence surfaces at the client.
const HASH_HEX_64 = /^[0-9a-f]{64}$/
// Standard Base64 (§B.6): RFC 4648 §4, with padding, not URL-safe.
const STANDARD_B64 = /^[A-Za-z0-9+/]+=*$/
// App Attest key IDs are SHA-256(publicKey) base64 with padding → exactly 44 chars.
const APP_ATTEST_KEY_ID_REGEX = /^[A-Za-z0-9+/]{43}=$/

/**
 * Full validation for appAttestKeyId: canonical 44-char standard Base64 AND
 * base64-decodes cleanly to exactly 32 bytes (the SHA-256 of the public key
 * per §B.6). Both checks are required — a string that passes the regex can
 * still decode to the wrong number of bytes if it contains base64-invalid
 * byte sequences, and catching that here returns a 400 instead of a 401 at
 * crypto time.
 */
const appAttestKeyId = z
  .string()
  .regex(APP_ATTEST_KEY_ID_REGEX, "appAttestKeyId must be standard Base64, 44 chars (see Appendix B.6)")
  .refine(
    (v) => {
      try {
        return Buffer.from(v, "base64").length === 32
      } catch {
        return false
      }
    },
    { message: "appAttestKeyId must base64-decode to exactly 32 bytes" },
  )

const base64 = z.string().regex(STANDARD_B64, "must be base64-encoded").min(1)

// ── POST /v2/register ───────────────────────────────────────────────────────

export const postV2RegisterSchema = z.object({
  appAttestKeyId,
  attestation: base64,
})

export type PostV2RegisterRequest = z.infer<typeof postV2RegisterSchema>

// ── POST /v2/transfer ───────────────────────────────────────────────────────

export const postV2TransferSchema = z.object({
  appAttestKeyId,
  recipientHash: z
    .string()
    .regex(HASH_HEX_64, "recipientHash must be 64 lowercase hex chars (§C.2)"),
  encryptedSender: base64,
  assertion: base64,
})

export type PostV2TransferRequest = z.infer<typeof postV2TransferSchema>

// ── GET /v2/transfers/:recipientHash ────────────────────────────────────────

export const getV2TransfersParamsSchema = z.object({
  recipientHash: z
    .string()
    .regex(HASH_HEX_64, "recipientHash must be 64 lowercase hex chars (§C.2)"),
})

export type GetV2TransfersParams = z.infer<typeof getV2TransfersParamsSchema>

// ── POST /v2/device/revoke ──────────────────────────────────────────────────

export const postV2RevokeSchema = z.object({
  appAttestKeyId,
  assertion: base64,
})

export type PostV2RevokeRequest = z.infer<typeof postV2RevokeSchema>

// ── X-App-Version header grammar (§4.5) ─────────────────────────────────────

export const appVersionSchema = z
  .string()
  .regex(VERSION_REGEX, "X-App-Version must match canonical major.minor.patch (see §4.5)")
