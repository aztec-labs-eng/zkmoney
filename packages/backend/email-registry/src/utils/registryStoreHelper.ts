import { z } from "zod"

// Custom hex string validator - 32 bytes with 0x prefix (66 hex characters)
export const hexString = z
  .string()
  .length(66, "Must be 32 bytes with 0x prefix (66 hex characters)")
  .regex(/^0x[0-9a-fA-F]{64}$/, "Must be a valid hex string with 0x prefix")

export const storeMappingSchema = z.object({
  emailHash: hexString,
  subHash: hexString,
  networkId: hexString,
})

export const getEmailHashSchema = z.object({
  emailHash: hexString,
  networkId: hexString,
})

export const networkISchema = z.object({
  networkId: hexString,
})

export const jwkNetworkIdSchema = z.object({
  jwkId: hexString,
  networkId: hexString,
})

export type StoreMappingInput = z.infer<typeof storeMappingSchema>
