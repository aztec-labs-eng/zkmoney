import { z } from "zod"
import { L2_ADDRESS_REGEX } from "./shared.js"

export const resolveOwnerParamsSchema = z.object({
  address: z
    .string()
    .regex(L2_ADDRESS_REGEX, "Invalid address: must be 0x-prefixed 32-byte hex"),
})

export type ResolveOwnerParams = z.infer<typeof resolveOwnerParamsSchema>
