import { AztecAddress } from "@aztec-labs/aztec.js/addresses"

/** The account address a user typed, or undefined when the text is not an address. */
export function parseAccountAddress(text: string): AztecAddress | undefined {
  const trimmed = text.trim()
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(trimmed)) return undefined
  try {
    return AztecAddress.fromStringUnsafe(trimmed)
  } catch {
    return undefined
  }
}
