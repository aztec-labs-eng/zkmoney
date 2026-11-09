// L1 (EVM) addresses are 20 bytes.
export const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** True for `0x0`, `0x00…0` — any all-zero hex string. */
export function isAllZeroHex(value: string): boolean {
  return /^0x0+$/i.test(value)
}

/** A well-formed, non-zero L1 address, for a field a caller skips rather than rejects. */
export function isWellFormedNonZeroL1Address(value: unknown): value is string {
  return typeof value === "string" && L1_ADDRESS.test(value) && !isAllZeroHex(value)
}
