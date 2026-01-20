import { type AztecNode } from "@aztec/aztec.js/node"
import {
  EXPECTED_ESCROW_CLASS_ID,
  EXPECTED_TOKEN_CLASS_ID,
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW,
} from "./constants"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Result, ok, err, ResultAsync } from "neverthrow"
import { emailSchema, txHashSchema, aztecAddressSchema, paylinkSchema } from "./validationHelper"
import { type ContractInstanceWithAddress } from '@aztec/aztec.js/contracts'
import { computeAddress, deriveKeys } from "@aztec/stdlib/keys"
import { Fr } from "@aztec/aztec.js/fields"


// Rate limiting store (in production, use Redis or similar)
//TODO: Investigate whether this is the best option
export const rateLimitStore = new Map<string, { count: number; resetTime: number }>()

// Export for testing purposes
export const clearRateLimitStore = () => {
  rateLimitStore.clear()
}

export const checkRateLimit = (ip: string): Result<void, string> => {
  const now = Date.now()
  const clientData = rateLimitStore.get(ip)

  if (!clientData || now > clientData.resetTime) {
    // Reset or initialize
    rateLimitStore.set(ip, {
      count: 1,
      resetTime: now + RATE_LIMIT_WINDOW,
    })
    return ok(undefined)
  }

  if (clientData.count >= RATE_LIMIT_MAX_REQUESTS) {
    return err("Rate limit exceeded")
  }

  clientData.count++
  return ok(undefined)
}

// Clean up expired rate limit entries periodically
setInterval(() => {
  const now = Date.now()
  for (const [ip, data] of rateLimitStore.entries()) {
    if (now > data.resetTime) {
      rateLimitStore.delete(ip)
    }
  }
}, RATE_LIMIT_WINDOW)

export const isValidEmail = (email: string): Result<void, string> => {
  const result = emailSchema.safeParse(email)
  return result.success ? ok(undefined) : err("Invalid email format")
}

export const isValidTxHash = (txHash: string): Result<void, string> => {
  const result = txHashSchema.safeParse(txHash)
  return result.success ? ok(undefined) : err("Invalid transaction hash format")
}

export const isValidAztecAddress = (address: string): Result<void, string> => {
  const result = aztecAddressSchema.safeParse(address)
  return result.success ? ok(undefined) : err("Invalid Aztec address format")
}

export const isValidPaylink = (paylink: string): Result<void, string> => {
  const result = paylinkSchema.safeParse(paylink)
  return result.success ? ok(undefined) : err(result.error.issues[0]?.message ?? "Invalid paylink format")
}

export const sanitizeEmail = (email: string): string => {
  // Remove any potential injection characters
  return email.replace(/[\r\n\0]/g, "").trim()
}

// Derive escrow address from secret and partial parameters
export const deriveEscrowAddress = (
  secret: string,
  partial: string,
): ResultAsync<AztecAddress, string> => {
  return ResultAsync.fromPromise(
    (async () => {
      const secretFr = Fr.fromString(secret)
      const partialFr = Fr.fromString(partial)

      const escrowPublicKeys = (await deriveKeys(secretFr)).publicKeys
      const escrowAddress = await computeAddress(escrowPublicKeys, partialFr)

      return escrowAddress
    })(),
    (error) => {
      console.error("Failed to derive keys or compute address:", error)
      return "Invalid secret or partial parameters"
    },
  )
}

// Validate that an address corresponds to a deployed contract
export const validateContractExists = (
  aztecNode: AztecNode,
  address: string,
  contractType: string,
): ResultAsync<void, string> => {
  // First validate the address format
  const addressValidation = isValidAztecAddress(address)
  if (addressValidation.isErr()) {
    return ResultAsync.fromSafePromise(Promise.resolve()).andThen(() =>
      err(`Invalid ${contractType} address format`),
    )
  }

  return ResultAsync.fromPromise<
  ContractInstanceWithAddress | null,
  string>(
    aztecNode.getContract(AztecAddress.fromString(address)).then(contract => contract ?? null),
    (error) => {
      console.error(`Error validating ${contractType} contract:`, error)
      return `Failed to validate ${contractType} contract`
    },
  ).andThen((contractInstance) => {
    if (!contractInstance || !contractInstance.currentContractClassId) {
      return err(`${contractType} contract not found`)
    }

    // skip this in development as class ids could be different from the production ones
    if (process.env.NODE_ENV === "production") {
      if (contractType === "Escrow") {
        if (contractInstance.currentContractClassId.toString() !== EXPECTED_ESCROW_CLASS_ID) {
          return err("Escrow contract has invalid class ID")
        }
      } else if (contractType === "Token") {
        if (contractInstance.currentContractClassId.toString() !== EXPECTED_TOKEN_CLASS_ID) {
          return err("Token contract has invalid class ID")
        }
      }
    }

    return ok(undefined)
  })
}
