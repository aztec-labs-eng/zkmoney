export * from "./shortenAddr"
export * from "./constants"
export * from "./nukePXE"
export * from "./compAddrToAztecAddr"
export * from "./faucet"
export * from "./copyToClipboard"

export function isDefined<T>(value: T, name: string): value is NonNullable<T> {
  if (value === undefined || value === null) {
    const stack = new Error().stack
    const callerLine = stack?.split("\n")[2] || "Unknown location"
    console.log("Undefined value:", name, "\nCalled:", callerLine.trim())
    return false
  }
  return true
}
