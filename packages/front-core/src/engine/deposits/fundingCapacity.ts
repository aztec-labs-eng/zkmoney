import {
  evaluateCapacityEligibility,
  type CapacityEligibility,
  type CapacityEligibilityInput,
} from "../../oxide/portalCapacityEligibility"
import { WalletError } from "../errors"

export type CapacityFinding = "fits" | "unknown" | "short" | "unsupported"

export type UnknownCapacityPolicy = "hold" | "proceed"

export function capacityFinding(eligibility: CapacityEligibility): CapacityFinding {
  switch (eligibility.kind) {
    case "fits":
      return "fits"
    case "checking":
    case "stale":
      return "unknown"
    case "unavailable":
      return eligibility.error instanceof WalletError &&
        eligibility.error.code === "deposit.capacityUnbounded" &&
        eligibility.error.data?.reason === "chain-mismatch"
        ? "unsupported"
        : "unknown"
    case "amount-unknown":
      return eligibility.zero ? "short" : "unknown"
    case "exceeds-operation-cap":
    case "exceeds-ceiling":
    case "exceeds-available":
      return "short"
    case "unsupported":
      return eligibility.reason === "no-capacity-getters" ? "unknown" : "unsupported"
  }
}

export function capacityAllowsFunding(
  eligibility: CapacityEligibility,
  unknownCapacity: UnknownCapacityPolicy,
): boolean {
  const finding = capacityFinding(eligibility)
  return finding === "fits" || (finding === "unknown" && unknownCapacity === "proceed")
}

export function fundingEligibility(
  input: CapacityEligibilityInput & { unknownCapacity?: UnknownCapacityPolicy },
): CapacityEligibility {
  const eligibility = evaluateCapacityEligibility(input)
  const { state } = input
  if (
    input.unknownCapacity !== "proceed" ||
    state.status !== "unavailable" ||
    !state.lastWasFresh ||
    !state.lastSnapshot ||
    state.lastFetchedAt === undefined
  ) {
    return eligibility
  }
  const last = evaluateCapacityEligibility({
    ...input,
    state: {
      status: "fresh",
      key: state.key,
      snapshot: state.lastSnapshot,
      fetchedAt: state.lastFetchedAt,
    },
  })
  const finding = capacityFinding(last)
  return finding === "short" || finding === "unsupported" ? last : eligibility
}
