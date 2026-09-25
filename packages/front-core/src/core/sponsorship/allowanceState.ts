import type { ClaimFpcAllowance } from "@obsidion/sdk"

/**
 * What a sponsored-transaction allowance lets the user do next. Only a summary read can say
 * `renews-on-next-action` or give `renewsAt`; an older ClaimFPC leaves a stored zero on a renewing
 * rail as `exhausted-renewal-unknown`, which must not block an action the chain may still pay for.
 */
export type SponsoredAllowanceState =
  | { kind: "not-subscribed"; maxTx: number; renews: boolean }
  | { kind: "available"; available: number; renews: boolean }
  | { kind: "renews-on-next-action"; available: number }
  | {
      kind: "exhausted"
      /** Chain seconds at which the next batch can renew the allowance. */
      renewsAt: number
      /** Chain seconds of the block the read was evaluated at. */
      anchorTimestamp: number
    }
  | { kind: "exhausted-renewal-unknown" }
  | { kind: "does-not-renew" }

export function deriveAllowanceState(allowance: ClaimFpcAllowance): SponsoredAllowanceState {
  const renews = allowance.refillPeriod > 0
  if (!allowance.subscribed) return { kind: "not-subscribed", maxTx: allowance.maxTx, renews }
  if (allowance.source === "summary") {
    if (allowance.spendable) {
      return allowance.nextUses > 0
        ? { kind: "available", available: allowance.available, renews }
        : { kind: "renews-on-next-action", available: allowance.available }
    }
    return allowance.renewsAt === undefined
      ? { kind: "does-not-renew" }
      : {
          kind: "exhausted",
          renewsAt: allowance.renewsAt,
          anchorTimestamp: allowance.anchor.timestamp,
        }
  }
  if (allowance.uses > 0) return { kind: "available", available: allowance.uses, renews }
  return renews ? { kind: "exhausted-renewal-unknown" } : { kind: "does-not-renew" }
}

/**
 * Whether the allowance pays for `uses` more sponsored batches. A subscribe spends the first use of
 * the allowance it opens. A stored zero whose renewal the read cannot confirm counts as none.
 */
export function allowanceCovers(state: SponsoredAllowanceState, uses: number): boolean {
  switch (state.kind) {
    case "not-subscribed":
      return state.maxTx >= uses
    case "available":
    case "renews-on-next-action":
      return state.available >= uses
    default:
      return false
  }
}

/** Whether the read proves the next sponsored batch on this rail fails for want of a use. */
export function allowanceBlocksSponsoredAction(state: SponsoredAllowanceState): boolean {
  return state.kind === "exhausted" || state.kind === "does-not-renew"
}

/**
 * Seconds until an exhausted allowance can renew, counted from the read's anchor and the wall time
 * elapsed since it was observed. 0 means the wait has passed and the allowance must be read again;
 * it does not mean the allowance renewed.
 */
export function allowanceRenewalWaitSeconds(
  state: Extract<SponsoredAllowanceState, { kind: "exhausted" }>,
  observedAtMs: number,
  nowMs: number,
): number {
  const elapsed = Math.max(0, Math.floor((nowMs - observedAtMs) / 1000))
  return Math.max(0, state.renewsAt - state.anchorTimestamp - elapsed)
}
