import { z } from "zod"

const HASH_HEX_64 = /^[0-9a-fA-F]{64}$/
const BASE64 = /^[A-Za-z0-9+/]+=*$/
// Ed25519 public key: 32 bytes → 44 base64 chars (with padding)
const ED25519_PUBKEY_B64 = /^[A-Za-z0-9+/]{43}=$/
// Ed25519 signature: 64 bytes → 88 base64 chars (with padding)
const ED25519_SIG_B64 = /^[A-Za-z0-9+/]{86}==$/

// POST /register
export const registerDeviceSchema = z.object({
  senderHash: z
    .string()
    .regex(HASH_HEX_64, "senderHash must be 64-char hex (SHA256)")
    .transform((v) => v.toLowerCase()),
  attestation: z.string().min(1, "attestation is required"),
  keyId: z.string().min(1, "keyId is required"),
  devicePublicKey: z
    .string()
    .regex(ED25519_PUBKEY_B64, "devicePublicKey must be base64-encoded Ed25519 key (44 chars)"),
})

export type RegisterDeviceRequest = z.infer<typeof registerDeviceSchema>

// POST /transfer
export const postTransferSchema = z.object({
  senderHash: z
    .string()
    .regex(HASH_HEX_64, "senderHash must be 64-char hex (SHA256)")
    .transform((v) => v.toLowerCase()),
  recipientHash: z
    .string()
    .regex(HASH_HEX_64, "recipientHash must be 64-char hex (no 0x prefix)")
    .transform((v) => v.toLowerCase()),
  encryptedSender: z
    .string()
    .regex(BASE64, "encryptedSender must be base64-encoded")
    .min(1, "encryptedSender is required"),
  deviceKeyId: z.number().int().positive("deviceKeyId must be a positive integer"),
  signature: z
    .string()
    .regex(ED25519_SIG_B64, "signature must be base64-encoded Ed25519 signature (88 chars)"),
})

export type PostTransferRequest = z.infer<typeof postTransferSchema>

// GET /transfers/:recipientHash params
export const getTransfersParamsSchema = z.object({
  recipientHash: z
    .string()
    .regex(HASH_HEX_64, "recipientHash must be 64-char hex")
    .transform((v) => v.toLowerCase()),
})

export type GetTransfersParams = z.infer<typeof getTransfersParamsSchema>
