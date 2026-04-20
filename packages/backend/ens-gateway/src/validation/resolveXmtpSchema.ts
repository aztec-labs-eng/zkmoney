import { z } from "zod"
import { ETH_ADDRESS_REGEX } from "./shared.js"

export const resolveXmtpParamsSchema = z.object({
  xmtpAddress: z
    .string()
    .regex(ETH_ADDRESS_REGEX, "Invalid xmtpAddress: must be 0x-prefixed 20-byte hex"),
})

export type ResolveXmtpParams = z.infer<typeof resolveXmtpParamsSchema>
