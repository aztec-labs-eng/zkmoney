import { OxideManifestValidationError, requirePattern } from "./validation.js"

export const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
export const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

export function isAllZeroHex(value: string): boolean {
  return /^0x0+$/i.test(value)
}

export function isWellFormedNonZeroL1Address(value: unknown): value is string {
  return typeof value === "string" && L1_ADDRESS.test(value) && !isAllZeroHex(value)
}

export function requireNonZeroL1Address(value: unknown, field: string): string {
  const v = requirePattern(value, L1_ADDRESS, field)
  if (isAllZeroHex(v))
    throw new OxideManifestValidationError(`oxide env registry: ${field} is the zero address`)
  return v
}

export function requireNonZeroL2Address(value: unknown, field: string): string {
  const v = requirePattern(value, L2_ADDRESS, field)
  if (isAllZeroHex(v))
    throw new OxideManifestValidationError(`oxide env registry: ${field} is the zero address`)
  return v
}
