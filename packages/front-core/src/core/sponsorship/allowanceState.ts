import type { ClaimFpcAllowance } from "@obsidion/sdk"

export type SponsoredAllowanceState =
  | { kind: "not-subscribed"; maxTx: number; renews: boolean }
  | { kind: "available"; available: number; renews: boolean }
  | { kind: "renewal-unknown"; maxTx: number }
  | { kind: "does-not-renew" }

export function deriveAllowanceState(allowance: ClaimFpcAllowance): SponsoredAllowanceState {
  const renews = allowance.refillPeriod > 0
  if (!allowance.subscribed) return { kind: "not-subscribed", maxTx: allowance.maxTx, renews }
  if (allowance.uses > 0) return { kind: "available", available: allowance.uses, renews }
  return renews ? { kind: "renewal-unknown", maxTx: allowance.maxTx } : { kind: "does-not-renew" }
}

export function allowanceCovers(state: SponsoredAllowanceState, uses: number): boolean {
  switch (state.kind) {
    case "not-subscribed":
      return state.maxTx >= uses
    case "available":
      return state.available >= uses
    default:
      return false
  }
}

export function allowanceBlocksSponsoredAction(state: SponsoredAllowanceState): boolean {
  return state.kind === "does-not-renew"
}
