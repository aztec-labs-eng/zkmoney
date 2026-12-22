import type { SipaPortalTerms } from "@obsidion/sdk"
import { admitDeposit, type DepositAdmission } from "../../core/services/limits/depositAdmission"
import { NOMINAL_USD_VALUATION } from "../../core/services/limits/amountLimits"
import {
  evaluateCapacityEligibility,
  type CapacityEligibility,
  type RequiredCredit,
} from "../../oxide/portalCapacityEligibility"
import type {
  PortalCapacityKey,
  PortalCapacityState,
  PortalCapacityStore,
} from "../../oxide/portalCapacityStore"
import { sipaRequiredCredit } from "../../oxide/sipaProcessingReason"
import type { SipaDeposit } from "./sipaDeposits"

export type CapacityTarget =
  | { kind: "active"; token?: string }
  | { kind: "recorded"; sipaAddress: string }
  | { kind: "unproven" }

export interface TargetCapacity {
  resolution: "resolved" | "pending" | "failed" | "missing"
  key?: PortalCapacityKey
  store?: PortalCapacityStore
  state?: PortalCapacityState
  record?: SipaDeposit
  terms?: SipaPortalTerms
  unknown?: CapacityEligibility
  retry: () => void
}

export function targetEligibility(
  capacity: TargetCapacity,
  required: RequiredCredit,
  now: number,
): CapacityEligibility {
  const { store, state, unknown } = capacity
  if (unknown) return unknown
  if (!store || !state) return { kind: "checking" }
  return evaluateCapacityEligibility({
    state,
    required,
    now,
    staleAfterMs: store.policy.staleAfterMs,
  })
}

export function registrationAdmission(
  capacity: TargetCapacity,
  askAtomic: bigint | undefined,
  token: { symbol: string; decimals: number },
): DepositAdmission | undefined {
  const { record, terms: read } = capacity
  if (!record || !read || askAtomic === undefined) return undefined
  const decimals = record.tokenDecimals ?? token.decimals
  const credit = sipaRequiredCredit(
    { ...record, tokenDecimals: decimals, amountAtomic: askAtomic.toString() },
    read,
  )
  if (credit.status !== "known") return undefined
  return admitDeposit(
    {
      token: { symbol: token.symbol, decimals, settlesIn: credit.token, swapped: false },
      depositFeeAtomic: askAtomic - credit.atomic,
      minimumAtomic: 0n,
    },
    {
      landedAtomic: askAtomic,
      gross: { atomic: askAtomic, decimals, valuation: NOMINAL_USD_VALUATION },
    },
  )
}

export type CapacityHold = "capacity" | "ceiling" | "protocol"

export function capacityHold(eligibility: CapacityEligibility): CapacityHold | undefined {
  switch (eligibility.kind) {
    case "exceeds-available":
      return "capacity"
    case "exceeds-ceiling":
      return "ceiling"
    case "exceeds-operation-cap":
      return "protocol"
    default:
      return undefined
  }
}
