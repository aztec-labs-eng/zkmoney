import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"

/**
 * What a sponsored allowance read shows, in AZTEC base units. `available` is the most one batch can
 * cost now: 0 on a rail that renews while the account waits for its refill.
 */
export type SponsoredAllowanceState =
  | { kind: "not-subscribed"; allowance: bigint; renews: boolean }
  | { kind: "available"; available: bigint; allowance: bigint; renews: boolean }
  | { kind: "does-not-renew" }

export function deriveAllowanceState(read: ClaimFpcAllowance): SponsoredAllowanceState {
  const { subscribed, spendable, allowance, refillPeriod } = read
  const renews = refillPeriod > 0
  if (!subscribed) return { kind: "not-subscribed", allowance, renews }
  if (spendable === 0n && !renews) return { kind: "does-not-renew" }
  return { kind: "available", available: spendable, allowance, renews }
}

/** Whether a batch that costs `cost` AZTEC can be paid now. A subscribe opens the whole allowance. */
export function allowanceCovers(state: SponsoredAllowanceState, cost: bigint): boolean {
  switch (state.kind) {
    case "not-subscribed":
      return state.allowance >= cost
    case "available":
      return state.available >= cost
    case "does-not-renew":
      return false
  }
}

/**
 * Throws where `allowance` cannot pay a batch that charges `charge`: `sponsorship.feesTooHigh` for a
 * charge above the rail's whole allowance, which only cheaper L1 gas lifts, and
 * `sponsorship.allowanceExhausted` for one above what is left.
 */
export function assertAllowancePays(allowance: SponsoredAllowanceState, charge: bigint): void {
  if (allowanceCovers(allowance, charge)) return
  const aboveRail = allowance.kind !== "does-not-renew" && charge > allowance.allowance
  throw new WalletError(
    aboveRail ? "sponsorship.feesTooHigh" : "sponsorship.allowanceExhausted",
    `the batch charges ${charge} AZTEC base units`,
  )
}

/** Whether the read proves no sponsored batch on this rail can be paid again. */
export function allowanceBlocksSponsoredAction(state: SponsoredAllowanceState): boolean {
  return state.kind === "does-not-renew"
}
