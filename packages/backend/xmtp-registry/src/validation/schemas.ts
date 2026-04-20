import { z } from "zod"

const HASH_HEX_64 = /^[0-9a-fA-F]{64}$/
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const INBOX_ID_HEX = /^[0-9a-fA-F]{2,128}$/

/**
 * POST /register
 *
 * The client sends a pre-hashed `tagHash` (SHA256 of the
 * domain-separated normalized tag) — the server never sees the plaintext tag.
 * App Attest fields bind the registration to a specific unmodified iOS app.
 */
export const registerXmtpIdentifierSchema = z.object({
  tagHash: z
    .string()
    .regex(HASH_HEX_64, "tagHash must be 64-char hex (SHA256)")
    .transform((v) => v.toLowerCase()),
  xmtpAddress: z
    .string()
    .regex(EVM_ADDRESS, "xmtpAddress must be a 0x-prefixed 40-char hex EVM address"),
  xmtpInboxId: z
    .string()
    .regex(INBOX_ID_HEX, "xmtpInboxId must be hex (2-128 chars)")
    .transform((v) => v.toLowerCase())
    .optional(),
  attestation: z.string().min(1, "attestation is required"),
  keyId: z.string().min(1, "keyId is required"),
})

export type RegisterXmtpIdentifierRequest = z.infer<typeof registerXmtpIdentifierSchema>

/**
 * GET /resolve/:tagHash — params schema. Public endpoint, rate-limited.
 */
export const resolveParamsSchema = z.object({
  tagHash: z
    .string()
    .regex(HASH_HEX_64, "tagHash must be 64-char hex")
    .transform((v) => v.toLowerCase()),
})

export type ResolveParams = z.infer<typeof resolveParamsSchema>
