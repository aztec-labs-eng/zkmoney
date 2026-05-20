import { z } from "zod"
import { ETH_ADDRESS_REGEX } from "./shared.js"

const ROLLUP_ERROR = "Missing or invalid query parameter: rollup"

export const resolveXmtpParamsSchema = z.object({
  xmtpAddress: z
    .string()
    .regex(ETH_ADDRESS_REGEX, "Invalid xmtpAddress: must be 0x-prefixed 20-byte hex"),
})

export const resolveXmtpQuerySchema = z.object({
  rollup: z
    .string({
      required_error: ROLLUP_ERROR,
      invalid_type_error: ROLLUP_ERROR,
    })
    .min(1, ROLLUP_ERROR)
    .max(128, ROLLUP_ERROR),
})

export type ResolveXmtpParams = z.infer<typeof resolveXmtpParamsSchema>
export type ResolveXmtpQuery = z.infer<typeof resolveXmtpQuerySchema>
