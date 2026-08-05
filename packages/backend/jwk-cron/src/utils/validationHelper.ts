import { z } from "zod"

// bn-254-sized decimal string: the network id derived from the first block hash.
export const bigIntStringSchema = z
  .string()
  .regex(/^[0-9]+$/, "Must be a valid network ID")
  .min(76, "Must be a valid network ID")
  .max(78, "Must be a valid network ID")

export const jwkIdSchema = z.object({
  jwkId: z.bigint(),
  networkId: bigIntStringSchema,
})
