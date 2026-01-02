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
