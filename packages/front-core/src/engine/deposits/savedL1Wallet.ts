/** A saved L1 wallet the deposit and withdraw sheets offer, and whether the connected wallet permits it. */
import type { Address, Hex } from "viem"
import type { Contact } from "../contacts/contacts"

export interface SavedL1Wallet {
  address: Address
  /** The user's label, else the wallet app it was funded from; unset when neither is known. */
  name?: string
  entry: Contact
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The wallet's spelling of `address`, if the wallet permits it. */
export function permittedAccount(accounts: readonly Hex[], address: string): Hex | undefined {
  return accounts.find((a) => sameAddress(a, address))
}
