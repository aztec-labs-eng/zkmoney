import { getAddress, isAddress } from "viem"
import { normalize } from "viem/ens"

export type Recipient = { kind: "address"; address: `0x${string}` } | { kind: "ens"; name: string }

export class RecipientError extends Error {}

/**
 * Accepts a hex address (checksum validated when mixed-case) or an ENS name
 * (normalized; resolution, including CCIP-read offchain names, happens later
 * against mainnet).
 */
export function classifyRecipient(raw: unknown): Recipient {
  if (typeof raw !== "string") throw new RecipientError("Recipient must be a string")
  const input = raw.trim()
  if (input.length === 0 || input.length > 253) {
    throw new RecipientError("Recipient must be an Ethereum address or ENS name")
  }
  if (input.startsWith("0x") || input.startsWith("0X")) {
    if (!isAddress(input)) throw new RecipientError("Invalid Ethereum address")
    return { kind: "address", address: getAddress(input) }
  }
  let name: string
  try {
    name = normalize(input)
  } catch {
    throw new RecipientError("Invalid ENS name")
  }
  if (!name.includes(".") || name.startsWith(".") || name.endsWith(".")) {
    throw new RecipientError("Invalid ENS name")
  }
  return { kind: "ens", name }
}
