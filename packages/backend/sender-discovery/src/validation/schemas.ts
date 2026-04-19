import { z } from "zod"
import { VERSION_REGEX } from "../appAttest/constants.js"

// ── Shared primitives ───────────────────────────────────────────────────────

// Lowercase-hex-only: clients MUST lowercase recipientHash before sending.
// Reject uppercase with 400 so any canonicalization divergence surfaces at
// the client rather than being silently normalized away.
const HASH_HEX_64 = /^[0-9a-f]{64}$/
// Standard Base64 (RFC 4648 §4): with padding, not URL-safe.
const STANDARD_B64 = /^[A-Za-z0-9+/]+=*$/
// App Attest key IDs are SHA-256(publicKey) base64 with padding → exactly 44 chars.
const APP_ATTEST_KEY_ID_REGEX = /^[A-Za-z0-9+/]{43}=$/

/**
 * Full validation for appAttestKeyId: canonical 44-char standard Base64 AND
 * base64-decodes cleanly to exactly 32 bytes (the SHA-256 of the public key).
 * Both checks are required — a string that passes the regex can still decode
 * to the wrong number of bytes if it contains base64-invalid byte sequences,
 * and catching that here returns a 400 instead of a 401 at crypto time.
 */
const appAttestKeyId = z
  .string()
  .regex(APP_ATTEST_KEY_ID_REGEX, "appAttestKeyId must be standard Base64, 44 chars")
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

// ── POST /register ──────────────────────────────────────────────────────────

export const postRegisterSchema = z.object({
  appAttestKeyId,
  attestation: base64,
})

export type PostRegisterRequest = z.infer<typeof postRegisterSchema>

// ── POST /transfer ──────────────────────────────────────────────────────────

export const postTransferSchema = z.object({
  appAttestKeyId,
  recipientHash: z
    .string()
    .regex(HASH_HEX_64, "recipientHash must be 64 lowercase hex chars"),
  encryptedSender: base64,
  assertion: base64,
})

export type PostTransferRequest = z.infer<typeof postTransferSchema>

// ── GET /transfers/:recipientHash ───────────────────────────────────────────

export const getTransfersParamsSchema = z.object({
  recipientHash: z
    .string()
    .regex(HASH_HEX_64, "recipientHash must be 64 lowercase hex chars"),
})

export type GetTransfersParams = z.infer<typeof getTransfersParamsSchema>

// ── POST /device/revoke ─────────────────────────────────────────────────────

export const postRevokeSchema = z.object({
  appAttestKeyId,
  assertion: base64,
})

export type PostRevokeRequest = z.infer<typeof postRevokeSchema>

// ── X-App-Version header grammar ────────────────────────────────────────────

export const appVersionSchema = z
  .string()
  .regex(VERSION_REGEX, "X-App-Version must match canonical major.minor.patch")
