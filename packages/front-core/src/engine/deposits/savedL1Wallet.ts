import type { Address, Hex } from "viem"
import type { Contact } from "../contacts/contacts"

export interface SavedL1Wallet {
  address: Address
  name?: string
  entry: Contact
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function permittedAccount(accounts: readonly Hex[], address: string): Hex | undefined {
  return accounts.find((a) => sameAddress(a, address))
}
