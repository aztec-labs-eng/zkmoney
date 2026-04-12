import { z } from "zod"
import { ETH_ADDRESS_REGEX } from "./shared.js"

export const depositStatusParamsSchema = z.object({
  depositAddress: z
    .string()
    .regex(ETH_ADDRESS_REGEX, "Invalid depositAddress: must be a 0x-prefixed 20-byte hex address"),
})

export type DepositStatusParams = z.infer<typeof depositStatusParamsSchema>
