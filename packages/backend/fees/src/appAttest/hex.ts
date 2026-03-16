/**
 * Normalize hex input for byte conversion.
 * Accepts values with or without 0x prefix.
 */
export function normalizeHex(input: string): string {
  return input.startsWith("0x") || input.startsWith("0X") ? input.slice(2) : input
}

export function hexToBuffer(input: string): Buffer {
  return Buffer.from(normalizeHex(input), "hex")
}
