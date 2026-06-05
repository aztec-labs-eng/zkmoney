import { z } from "zod"
import {
  L2_ADDRESS_REGEX,
  HEX_PREFIX_REGEX,
  TAG_REGEX,
  ETH_ADDRESS_REGEX,
  RESERVED_TAGS,
} from "./shared.js"

export const registerTagSchema = z.object({
  // Required fields
  tag: z
    .string()
    .min(1, "tag is required")
    .transform((v) => {
      let tag = v.trim().toLowerCase()
      if (tag.startsWith("@")) tag = tag.slice(1)
      if (tag.endsWith(".zk.money")) tag = tag.slice(0, -9)
      return tag
    })
    .pipe(
      z
        .string()
        .min(3, "Tag must be at least 3 characters")
        .max(32, "Tag must be at most 32 characters")
        .regex(TAG_REGEX, "Tag must be alphanumeric with hyphens, no leading/trailing hyphens"),
    )
    .refine((tag) => !RESERVED_TAGS.has(tag), "This tag is reserved"),
  l2Address: z
    .string()
    .regex(L2_ADDRESS_REGEX, "Invalid l2Address: must be 0x-prefixed 32-byte hex"),
  taggingPublicKey: z
    .string()
    .min(66, "taggingPublicKey too short")
    .max(134, "taggingPublicKey too long")
    .regex(HEX_PREFIX_REGEX, "Invalid taggingPublicKey: must be 0x-prefixed hex string"),
  rollupId: z.string().min(1, "rollupId is required"),
  signature: z.string().min(1, "signature is required"),
  xmtpAddress: z
    .string()
    .regex(ETH_ADDRESS_REGEX, "Invalid xmtpAddress: must be 0x-prefixed 20-byte hex"),

  // Optional fields
  attestAssertion: z.string().optional(),
  keyId: z.string().optional(),
  spendingPublicKey: z.string().optional(),
  viewingKeyNodeXpriv: z.string().optional(),
  refundBasePublicKey: z.string().optional(),
  stealthSignature: z.string().optional(),
})

export type RegisterTagRequest = z.infer<typeof registerTagSchema>
