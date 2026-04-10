import { z } from "zod"

const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/
const BASE64_REGEX = /^[A-Za-z0-9+/]+=*$/

// TODO: For the KeyId and the attestation, double check the max lengths

export const attestKeySchema = z.object({
  l2Address: z
    .string()
    .regex(L2_ADDRESS_REGEX, "Invalid l2Address: must be 0x-prefixed 32-byte hex"),
  keyId: z
    .string()
    .max(256, "Invalid keyId: must be a base64 string")
    .regex(BASE64_REGEX, "Invalid keyId: must be a base64 string"),
  attestation: z
    .string()
    .max(1_048_576, "Invalid attestation: must be a base64 string")
    .regex(BASE64_REGEX, "Invalid attestation: must be a base64 string"),
})

export type AttestKeyRequest = z.infer<typeof attestKeySchema>
