import { z } from "zod";
import { L2_ADDRESS_REGEX, HEX_PREFIX_REGEX, BASE64_REGEX } from "./shared.js";
// No separate signature field — the App Attest clientDataHash binds
// (l2Address, taggingPublicKey) together, so the attestation itself
// proves the identity binding.
// TODO: For the KeyId and the attestation, double check the max lengths
export const attestKeySchema = z.object({
    l2Address: z
        .string()
        .regex(L2_ADDRESS_REGEX, "Invalid l2Address: must be 0x-prefixed 32-byte hex"),
    taggingPublicKey: z
        .string()
        .min(66, "taggingPublicKey too short")
        .max(134, "taggingPublicKey too long")
        .regex(HEX_PREFIX_REGEX, "Invalid taggingPublicKey: must be 0x-prefixed hex string"),
    keyId: z
        .string()
        .max(256, "Invalid keyId: must be a base64 string")
        .regex(BASE64_REGEX, "Invalid keyId: must be a base64 string"),
    attestation: z
        .string()
        .max(1_048_576, "Invalid attestation: must be a base64 string")
        .regex(BASE64_REGEX, "Invalid attestation: must be a base64 string"),
});
//# sourceMappingURL=attestKeySchema.js.map