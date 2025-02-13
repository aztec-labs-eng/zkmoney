export * from "./shortenAddr"
export * from "./constants"
export * from "./webAuthnModule"
export * from "./testAccounts"

export function isDefined<T>(value: T, name: string): value is NonNullable<T> {
  if (value === undefined || value === null) {
    const stack = new Error().stack
    const callerLine = stack?.split("\n")[2] || "Unknown location"
    console.warn("Undefined value:", name, "\nCalled from:", callerLine.trim())
    return false
  }
  return true
}

export function isCompleteAddress(address: string): boolean {
  return address.startsWith("0x") && address.length === 642
}

export * from "./paymentOptions"
export * from "./AddressGetter"
