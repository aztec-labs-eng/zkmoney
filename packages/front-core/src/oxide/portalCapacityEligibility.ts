import type { PortalCapacitySnapshot } from "@obsidion/sdk"
import {
  DEFAULT_PORTAL_CAPACITY_POLICY,
  type CapacityUnsupportedReason,
  type HeadCheck,
  type PortalCapacityState,
} from "./portalCapacityStore"

export type RequiredCredit =
  | { status: "known"; atomic: bigint; token: string; decimals: number }
  | { status: "unknown" }

export type CapacityEstimate =
  | { status: "supported"; seconds: bigint }
  | { status: "unsupported" }
  | { status: "none" }

interface Observed {
  snapshot: PortalCapacitySnapshot
  fetchedAt: number
}

export type CapacityEligibility =
  | { kind: "checking" }
  | ({ kind: "stale"; reason: "age" } & Observed)
  | ({ kind: "stale"; reason: "head"; head: HeadCheck } & Observed)
  | {
      kind: "unavailable"
      error: unknown
      lastSnapshot?: PortalCapacitySnapshot
      lastFetchedAt?: number
    }
  | {
      kind: "unsupported"
      reason: CapacityUnsupportedReason | "amount-token-mismatch" | "amount-decimals-mismatch"
      detail: string
    }
  | { kind: "exceeds-operation-cap"; requiredAtomic: bigint; txAmountCap: bigint }
  | ({ kind: "amount-unknown"; low: boolean; zero: boolean } & Observed)
  | ({ kind: "exceeds-ceiling"; requiredAtomic: bigint } & Observed)
  | ({
      kind: "exceeds-available"
      requiredAtomic: bigint
      shortfallAtomic: bigint
      estimate: CapacityEstimate
    } & Observed)
  | ({ kind: "fits"; requiredAtomic: bigint; low: boolean } & Observed)

export interface CapacityEligibilityInput {
  state: PortalCapacityState
  required: RequiredCredit
  txAmountCap?: bigint
  now: number
  staleAfterMs?: number
}

export function evaluateCapacityEligibility(input: CapacityEligibilityInput): CapacityEligibility {
  const { state, required } = input
  const staleAfterMs = input.staleAfterMs ?? DEFAULT_PORTAL_CAPACITY_POLICY.staleAfterMs
  const snapshot = "snapshot" in state ? state.snapshot : undefined
  const txAmountCap = input.txAmountCap ?? snapshot?.txAmountCapAtomic

  if (required.status === "known") {
    if (required.token.toLowerCase() !== state.key.token.toLowerCase()) {
      return {
        kind: "unsupported",
        reason: "amount-token-mismatch",
        detail: `amount is in ${required.token}; capacity is metered in ${state.key.token}`,
      }
    }
    if (snapshot && required.decimals !== snapshot.decimals) {
      return {
        kind: "unsupported",
        reason: "amount-decimals-mismatch",
        detail: `amount has ${required.decimals} decimals; the token has ${snapshot.decimals}`,
      }
    }
    if (txAmountCap !== undefined && required.atomic > txAmountCap) {
      return { kind: "exceeds-operation-cap", requiredAtomic: required.atomic, txAmountCap }
    }
  }

  switch (state.status) {
    case "loading":
      return { kind: "checking" }
    case "unsupported":
      return { kind: "unsupported", reason: state.reason, detail: state.detail }
    case "unavailable":
      return {
        kind: "unavailable",
        error: state.error,
        lastSnapshot: state.lastSnapshot,
        lastFetchedAt: state.lastFetchedAt,
      }
    case "stale": {
      const observed = { snapshot: state.snapshot, fetchedAt: state.fetchedAt }
      return state.reason === "head"
        ? { kind: "stale", reason: "head", head: state.head, ...observed }
        : { kind: "stale", reason: "age", ...observed }
    }
  }

  const observed: Observed = { snapshot: state.snapshot, fetchedAt: state.fetchedAt }
  if (input.now - state.fetchedAt >= staleAfterMs)
    return { kind: "stale", reason: "age", ...observed }

  const { availableAtomic, globalLimitAtomic, rateAtomicPerSecond } = state.snapshot
  const low =
    availableAtomic <
    (txAmountCap !== undefined && txAmountCap < globalLimitAtomic ? txAmountCap : globalLimitAtomic)

  if (required.status === "unknown" || required.atomic <= 0n) {
    return { kind: "amount-unknown", low, zero: availableAtomic === 0n, ...observed }
  }
  if (required.atomic > globalLimitAtomic) {
    return { kind: "exceeds-ceiling", requiredAtomic: required.atomic, ...observed }
  }
  if (required.atomic > availableAtomic) {
    return {
      kind: "exceeds-available",
      requiredAtomic: required.atomic,
      shortfallAtomic: required.atomic - availableAtomic,
      estimate: rateAtomicPerSecond === 0n ? { status: "none" } : { status: "unsupported" },
      ...observed,
    }
  }
  return { kind: "fits", requiredAtomic: required.atomic, low, ...observed }
}

export function isCapacityAffirmative(
  eligibility: CapacityEligibility,
): eligibility is Extract<CapacityEligibility, { kind: "fits" }> {
  return eligibility.kind === "fits"
}
