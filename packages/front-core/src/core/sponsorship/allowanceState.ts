import {
  BATCH_FEE_ROOM,
  MAX_SPONSORED_CALLS,
  type ClaimFpcAllowance,
  type SponsoredRelays,
} from "@obsidion/sdk"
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

/** The most one batch can cost now, in AZTEC base units. A subscribe opens the whole allowance. */
export function spendableNow(state: SponsoredAllowanceState): bigint {
  switch (state.kind) {
    case "not-subscribed":
      return state.allowance
    case "available":
      return state.available
    case "does-not-renew":
      return 0n
  }
}

/** Whether a batch that costs `cost` AZTEC can be paid now. */
export function allowanceCovers(state: SponsoredAllowanceState, cost: bigint): boolean {
  return state.kind !== "does-not-renew" && spendableNow(state) >= cost
}

/**
 * Throws where `allowance` cannot pay a batch that charges `charge`: `sponsorship.feesTooHigh` for a
 * charge above the rail's whole allowance, which only cheaper L1 gas lifts, and
 * `sponsorship.allowanceExhausted` for one above what is left.
 *
 * TODO(ZKM-2994): offer a paid top-up where the allowance is exhausted.
 */
export function assertAllowancePays(allowance: SponsoredAllowanceState, charge: bigint): void {
  if (allowanceCovers(allowance, charge)) return
  const aboveRail = allowance.kind !== "does-not-renew" && charge > allowance.allowance
  throw new WalletError(
    aboveRail ? "sponsorship.feesTooHigh" : "sponsorship.allowanceExhausted",
    `the batch charges ${charge} AZTEC base units`,
  )
}

/**
 * The requests of `requested` that `allowance` pays for in one batch, with room for the batch's own
 * L2 fee. They are taken in order, passing over each one the rest does not cover. `kept` holds their
 * indexes.
 */
export function coveredRelays(
  allowance: SponsoredAllowanceState,
  requested: SponsoredRelays,
): SponsoredRelays & { kept: number[] } {
  const kept: number[] = []
  let charge = 0n
  for (const [i, { maxCost }] of requested.requests.entries()) {
    if (kept.length === MAX_SPONSORED_CALLS) break
    if (!allowanceCovers(allowance, BATCH_FEE_ROOM + charge + maxCost)) continue
    charge += maxCost
    kept.push(i)
  }
  return {
    kept,
    charge,
    calls: kept.map((i) => requested.calls[i]!),
    requests: kept.map((i) => requested.requests[i]!),
  }
}

/** Whether the read proves no sponsored batch on this rail can be paid again. */
export function allowanceBlocksSponsoredAction(state: SponsoredAllowanceState): boolean {
  return state.kind === "does-not-renew"
}
