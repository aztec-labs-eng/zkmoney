/** How fast a withdrawal releases: on its own, or sooner for a prover tip. */
export type WithdrawalSpeed = "standard" | "faster"

export function etaLabel(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60))
  if (minutes < 60) return `About ${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `About ${hours} h ${rest} min` : `About ${hours} h`
}
