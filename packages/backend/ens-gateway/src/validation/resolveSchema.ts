import { z } from "zod"
import { ETH_ADDRESS_REGEX, HEX_REGEX } from "./shared.js"

export const resolveParamsSchema = z.object({
  sender: z
    .string()
    .regex(ETH_ADDRESS_REGEX, "Invalid sender: must be a 0x-prefixed 20-byte hex address"),
  data: z.string().regex(HEX_REGEX, "Invalid data: must be a hex string"),
})

export type ResolveParams = z.infer<typeof resolveParamsSchema>
