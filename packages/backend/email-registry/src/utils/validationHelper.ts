import { z } from "zod"
import { ALLOWED_PAYLINK_DOMAINS, AZTEC_ADDRESS_LENGTH, MAX_EMAIL_LENGTH, MAX_PAYLINK_LENGTH, MAX_TX_HASH_LENGTH } from "./constants"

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

// Validation schemas
export const jwkIdSchema = z.object({
  jwkId: hexString,
  networkId: hexString,
})

export const subHashMappingSchema = z.object({
  emailHash: hexString,
  subHash: hexString,
  networkId: hexString,
})

export const getSubHashMappingSchema = z.object({
  emailHash: hexString,
  networkId: hexString,
})


// Zod schemas
export const emailSchema = z
  .email("Invalid email format")
  .max(MAX_EMAIL_LENGTH, "Invalid email format")

export const txHashSchema = z
  .string()
  .length(MAX_TX_HASH_LENGTH, "Invalid transaction hash format")
  .startsWith("0x", "Invalid transaction hash format")
  .regex(/^0x[a-fA-F0-9]{64}$/, "Invalid transaction hash format")

export const aztecAddressSchema = z
  .string()
  .length(AZTEC_ADDRESS_LENGTH, "Invalid Aztec address format")
  .startsWith("0x", "Invalid Aztec address format")
  .regex(/^0x[a-fA-F0-9]{64}$/, "Invalid Aztec address format")


export const paylinkQuerySchema = z.object({
  secret: hexString,
  sender: hexString,
  partial: hexString,
  token: hexString,
})

export const paylinkSchema = z
  .url()
  .max(MAX_PAYLINK_LENGTH, "Invalid paylink URL or domain not allowed")
  .superRefine((raw: string, ctx: z.RefinementCtx) => {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "Invalid paylink URL or domain not allowed"
      })
      return
    }

    // protocol
    if (!["http:", "https:"].includes(url.protocol)) {
      ctx.addIssue({
        code: "custom",
        message: "Invalid paylink URL or domain not allowed"
      })
      return
    }

    // domain allowlist
    const hostname = url.hostname.toLowerCase()
    const allowed = ALLOWED_PAYLINK_DOMAINS.some((domain) => {
      const d = domain.toLowerCase()
      if ((d === "localhost" || d === "127.0.0.1") && (hostname === "localhost" || hostname === "127.0.0.1")) {
        return true
      }
      return hostname === d || hostname.endsWith("." + d)
    })
    if (!allowed) {
      ctx.addIssue({
        code: "custom",
        message: "Invalid paylink URL or domain not allowed"
      })
      return
    }

    // path check - must be /email_payments
    if (url.pathname !== "/email_payments") {
      ctx.addIssue({
        code: "custom",
        message: "Invalid paylink path"
      })
      return
    }

    // query params validation
    const obj = Object.fromEntries(url.searchParams.entries())
    const parsed = paylinkQuerySchema.safeParse(obj)
    if (!parsed.success) {
      ctx.addIssue({
        code: "custom",
        message: "Paylink missing required parameters (secret, partial, sender, token)",
      })
    }
  })


export type StoreMappingInput = z.infer<typeof storeMappingSchema>
