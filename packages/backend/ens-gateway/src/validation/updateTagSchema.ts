import { z } from "zod"
import { L2_ADDRESS_REGEX, TAG_REGEX, RESERVED_TAGS } from "./shared.js"

const tagField = z
  .string()
  .min(1)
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

export const updateTagSchema = z.object({
  // Reserved check on newTag only — renames AWAY from a reserved tag must
  // stay possible (e.g. a tag grandfathered in before the blocklist).
  oldTag: tagField,
  newTag: tagField.refine((tag) => !RESERVED_TAGS.has(tag), "This tag is reserved"),
  l2Address: z
    .string()
    .regex(L2_ADDRESS_REGEX, "Invalid l2Address: must be 0x-prefixed 32-byte hex"),
  signature: z.string().min(1, "signature is required"),
  attestAssertion: z.string().optional(),
  keyId: z.string().optional(),
})

export type UpdateTagRequest = z.infer<typeof updateTagSchema>
