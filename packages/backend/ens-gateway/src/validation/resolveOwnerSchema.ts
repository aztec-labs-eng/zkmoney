import { z } from "zod"

const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/

export const resolveOwnerParamsSchema = z.object({
  address: z
    .string()
    .regex(L2_ADDRESS_REGEX, "Invalid address: must be 0x-prefixed 32-byte hex"),
})

export type ResolveOwnerParams = z.infer<typeof resolveOwnerParamsSchema>
