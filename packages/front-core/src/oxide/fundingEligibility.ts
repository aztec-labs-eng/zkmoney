/**
 * What shared deposit capacity establishes about new funding, from a store state's eligibility. Pure, so every
 * funding surface and the last check before a transfer read the same state the same way.
 */
import {
  evaluateCapacityEligibility,
  type CapacityEligibility,
  type CapacityEligibilityInput,
  type RequiredCredit,
} from "./portalCapacityEligibility"
import {
  PortalCapacityReferenceError,
  type PortalCapacityState,
  type PortalCapacityStore,
} from "./portalCapacityStore"

/**
 * What capacity establishes about new funding. `unknown`: no current read, a portal without capacity getters, or a
 * credit the route cannot compute. `short`: known capacity cannot take the deposit, now or ever; an empty bucket takes
 * no positive deposit. `unsupported`: the chain, portal, token or decimals do not match the bucket, including a node
 * that follows another chain.
 */
export type CapacityFinding = "fits" | "unknown" | "short" | "unsupported"

/**
 * How new funding treats an `unknown` finding. `hold`: it waits, and the capacity line says why. `proceed`: it goes
 * ahead and nothing is said.
 */
export type UnknownCapacityPolicy = "hold" | "proceed"

export function capacityFinding(eligibility: CapacityEligibility): CapacityFinding {
  switch (eligibility.kind) {
    case "fits":
      return "fits"
    case "checking":
    case "stale":
      return "unknown"
    case "unavailable":
      return eligibility.error instanceof PortalCapacityReferenceError &&
        eligibility.error.reason === "chain-mismatch"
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

/** Capacity alone allows new funding. The form and the last check before a transfer both ask this. */
export function capacityAllowsFunding(
  eligibility: CapacityEligibility,
  unknownCapacity: UnknownCapacityPolicy,
): boolean {
  const finding = capacityFinding(eligibility)
  return finding === "fits" || (finding === "unknown" && unknownCapacity === "proceed")
}

/**
 * Eligibility for new funding. Under `proceed`, a failed read does not hide a shortfall or mismatch that the last
 * fresh snapshot shows while that snapshot is still current.
 */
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

/**
 * The eligibility of `required` against an address's bucket: `unknown` while no bucket can be named, checking until
 * the bucket has a state. An unknown target stays non-affirmative.
 */
export function targetEligibility(
  capacity: {
    store?: Pick<PortalCapacityStore, "policy">
    state?: PortalCapacityState
    unknown?: CapacityEligibility
  },
  required: RequiredCredit,
): CapacityEligibility {
  const { store, state, unknown } = capacity
  if (unknown) return unknown
  if (!store || !state) return { kind: "checking" }
  return evaluateCapacityEligibility({
    state,
    required,
    now: Date.now(),
    staleAfterMs: store.policy.staleAfterMs,
  })
}
