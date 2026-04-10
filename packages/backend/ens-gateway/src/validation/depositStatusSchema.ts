import { z } from "zod"

const ETH_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/

export const depositStatusParamsSchema = z.object({
  depositAddress: z
    .string()
    .regex(ETH_ADDRESS_REGEX, "Invalid depositAddress: must be a 0x-prefixed 20-byte hex address"),
})

export type DepositStatusParams = z.infer<typeof depositStatusParamsSchema>
