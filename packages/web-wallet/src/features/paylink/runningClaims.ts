/**
 * Links with a claim in flight in this page, from any surface: Home offers no prompt for one. Module
 * state, so a claim outlives the screen that started it.
 */
const running = new Set<string>()

export function isClaimRunning(fragment: string): boolean {
  return running.has(fragment)
}

export function startClaim(fragment: string): void {
  running.add(fragment)
}

export function endClaim(fragment: string): void {
  running.delete(fragment)
}

/** Test seam. */
export function resetRunningClaims(): void {
  running.clear()
}
