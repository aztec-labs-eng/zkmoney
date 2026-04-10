import { z } from "zod"

const TAG_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

export const lookupTagParamsSchema = z.object({
  tag: z
    .string()
    .transform((v) => {
      let tag = v.trim().toLowerCase()
      if (tag.startsWith("@")) tag = tag.slice(1)
      if (tag.endsWith(".zkmoney")) tag = tag.slice(0, -8)
      return tag
    })
    .pipe(
      z
        .string()
        .min(3, "Tag must be at least 3 characters")
        .max(32, "Tag must be at most 32 characters")
        .regex(TAG_REGEX, "Tag must be alphanumeric with hyphens, no leading/trailing hyphens"),
    ),
})

export type LookupTagParams = z.infer<typeof lookupTagParamsSchema>
