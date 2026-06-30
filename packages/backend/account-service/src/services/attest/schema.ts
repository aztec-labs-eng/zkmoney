import { z } from "zod"

/** attestKey request body. keyId mirrors the gated routers' base64 key-id rule. */
export const AttestKeySchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id"),
  // A real App-Attest blob (two certs + authData, base64) is ~6 KB; cap well above
  // that but far below express.json's body limit so a crafted blob can't burn CPU.
  attestation: z.string().min(1, "attestation is required").max(16384),
})
