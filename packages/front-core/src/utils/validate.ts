import { z } from "zod"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export const validateAddress = (address: string): boolean => {
  try {
    AztecAddress.fromString(address)
    return true
  } catch {
    return false
  }
}

export const validateAmount = (amount: string): boolean => {
  return !Number.isNaN(Number(amount)) && Number(amount) > 0
}

// Zod schema for validating addContact inputs
export const addContactSchema = z.object({
  name: z.string().min(1, "Name cannot be empty"),
  address: z.string().refine((addr) => validateAddress(addr), { message: "Invalid Aztec Address" }),
  email: z.string().email("Invalid email format").optional(),
  verified: z.boolean().optional(),
  tag: z.string().optional(),
})
