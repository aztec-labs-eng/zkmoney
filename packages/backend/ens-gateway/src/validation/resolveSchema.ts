import { z } from "zod"

const ETH_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/
const HEX_REGEX = /^(0x)?[a-fA-F0-9]+$/

export const resolveParamsSchema = z.object({
  sender: z
    .string()
    .regex(ETH_ADDRESS_REGEX, "Invalid sender: must be a 0x-prefixed 20-byte hex address"),
  data: z.string().regex(HEX_REGEX, "Invalid data: must be a hex string"),
})

export type ResolveParams = z.infer<typeof resolveParamsSchema>
