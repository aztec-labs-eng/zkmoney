/**
 * Shared deposit capacity for an address the wallet shows, read from the bucket of the portal that address forwards
 * to: the target that names the bucket, what a front reads for it, and the eligibility and holds of an amount there.
 */
import { formatUnits } from "viem"
import type { SipaPortalTerms } from "@obsidion/sdk"
import { admitDeposit, type DepositAdmission } from "../../core/services/limits/depositAdmission"
import { NOMINAL_USD_VALUATION } from "../../core/services/limits/amountLimits"
import {
  authorizedEligibility,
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
  /** An address derived from the active deployment in this session, funded with `token`'s row when named. */
  | { kind: "active"; token?: string }
  /** A SIPA this wallet recorded; its origin names the forwarding table, and so the portal. */
  | { kind: "recorded"; sipaAddress: string }
  /** An address whose portal nothing proves. */
  | { kind: "unproven" }

export interface TargetCapacity {
  /**
   * `resolved`: the bucket is named. `pending`: its key is being read. `failed`: the key read failed
   * and `retry` reads it again. `missing`: nothing proves the portal, and no read can.
   */
  resolution: "resolved" | "pending" | "failed" | "missing"
  /** The bucket's key once resolved; for a recorded target, the original portal's. */
  key?: PortalCapacityKey
  store?: PortalCapacityStore
  state?: PortalCapacityState
  /** A recorded target's record and its row's terms, once read. */
  record?: SipaDeposit
  terms?: SipaPortalTerms
  /** Set while no store can be named: why capacity is not known for this address. */
  unknown?: CapacityEligibility
  /** For Check again: a new read, or a new attempt at the key. */
  retry: () => void
}

/**
 * The eligibility of `required` against the target's bucket; unknown targets stay non-affirmative.
 * A verified address's `ceiling` alone holds a deposit to it: no bucket meters one.
 */
export function targetEligibility(
  capacity: TargetCapacity,
  required: RequiredCredit,
  now: number,
  ceiling?: bigint,
): CapacityEligibility {
  if (ceiling !== undefined)
    return authorizedEligibility(required.status === "known" ? required.atomic : undefined, ceiling)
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

/**
 * The portal's answer for a registration ask sent to a recorded SIPA: the sweep keeps the record's
 * signed registration fee, as the SIPA's processing reads it, and credits the rest. Undefined until
 * that credit is known.
 */
export function registrationAdmission(
  capacity: TargetCapacity,
  askAtomic: bigint | undefined,
  token: { symbol: string; decimals: number },
): DepositAdmission | undefined {
  const { record, terms: read } = capacity
  if (!record || !read || askAtomic === undefined) return undefined
  const decimals = record.tokenDecimals ?? token.decimals
  const credit = sipaRequiredCredit(
    { ...record, tokenDecimals: decimals, amount: formatUnits(askAtomic, decimals) },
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

/** Why a fixed amount is held by known capacity: `capacity` may clear as it refills; the others never do. */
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
