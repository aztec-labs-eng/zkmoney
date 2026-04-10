import { z } from "zod"

const TAG_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

export const depositAddressParamsSchema = z.object({
  tag: z
    .string()
    .min(3, "Tag must be at least 3 characters")
    .max(32, "Tag must be at most 32 characters")
    .regex(TAG_REGEX, "Tag must be alphanumeric with hyphens, no leading/trailing hyphens"),
})

export type DepositAddressParams = z.infer<typeof depositAddressParamsSchema>
