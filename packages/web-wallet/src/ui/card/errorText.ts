import copy from "./CardScreen.copy"

/** What the user reads for a failed card call: the service's own message for a stub or a refusal, else a plain line. */
export function cardErrorText(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error as { code: string }
    if (code === "not_available") return copy.errors.notAvailable
    if (code === "not_available_funds") return copy.errors.notEnough
    if (code === "restricted") return copy.errors.restricted
  }
  return copy.errors.generic
}
