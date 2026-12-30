// hermes-check: skipped until S9 -- ZKM-2271
/**
 * What a funding surface says about shared deposit capacity, from a store state's eligibility. Pure, so the
 * connected deposit form, address surfaces and the limits sheet word the same state the same way.
 */
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { formatUnits } from "viem"
import * as copy from "./limitsCopy"
import { assetFigure, countsInOwnUnits } from "../format"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  capacityFinding,
  floorToTypeable,
  type CapacityEligibility,
  type PortalCapacityState,
  type RequiredCredit,
  type UnknownCapacityPolicy,
} from "@obsidion/front-core/headless"

/**
 * What the portal would credit for `amountAtomic`, in `token`, the capacity store's settlement
 * token: known only where `exactCredit` says the portal credits that amount.
 */
export function fundingRequired(
  token: string | undefined,
  {
    amountAtomic,
    decimals,
    exactCredit,
  }: { amountAtomic?: bigint; decimals: number; exactCredit: boolean },
): RequiredCredit {
  return token && exactCredit && amountAtomic !== undefined
    ? { status: "known", atomic: amountAtomic, token, decimals }
    : { status: "unknown" }
}

/** `editable`: the user types the amount. `fixed`: a request fixes it. `address`: no amount; never gates sharing. */
export type FundingMode = "editable" | "fixed" | "address"

export interface FundingCapacityInput {
  eligibility: CapacityEligibility
  mode: FundingMode
  /** Symbol of the settlement token capacity is metered in. */
  symbol: string
  /** Symbol of the token being sent. */
  sentSymbol: string
  /** The portal credits exactly the entered amount (settlement-token route). */
  exactCredit: boolean
  /** Smallest amount the form accepts; "Use available amount" is not offered below it. */
  minimumAtomic?: bigint
  /** Defaults to `hold`. */
  unknownCapacity?: UnknownCapacityPolicy
}

export interface FundingCapacityView {
  tone: "ok" | "warn" | "blocked" | "checking"
  /** One sentence about this amount and the current capacity. */
  statusText?: string
  /** What happens next: refill, or what to check. */
  detailText?: string
  /** Capacity alone allows new funding. Callers combine it with their own gates. */
  canFund: boolean
  offerRetry: boolean
  /** Entered amount for "Use available amount", when that is a valid smaller amount. */
  availableAmount?: string
}

/**
 * `12,400.5 DAI`, rounded down to cents so a shown amount never exceeds the real one; a coin that
 * counts in its own units, such as ETH, rounds down to its display decimals.
 */
export function capacityAmount(atomic: bigint, decimals: number, symbol: string): string {
  if (countsInOwnUnits(symbol)) return assetFigure(atomic, decimals, symbol)
  const cents =
    decimals > 2 ? atomic / 10n ** BigInt(decimals - 2) : atomic * 10n ** BigInt(2 - decimals)
  const whole = (cents / 100n).toLocaleString("en-US")
  const fraction = (cents % 100n).toString().padStart(2, "0").replace(/0+$/, "")
  return `${fraction ? `${whole}.${fraction}` : whole} ${symbol}`
}

/** The capacity row's text for a store state. The limits sheet uses the same words. */
export function capacityStateLabel(state: PortalCapacityState | undefined, symbol: string): string {
  if (!state || state.status === "loading") return copy.CAPACITY_CHECKING
  if (state.status === "unsupported") return copy.UNAVAILABLE
  if (state.status === "unavailable") {
    return state.lastSnapshot
      ? copy.notCurrent(
          capacityAmount(state.lastSnapshot.availableAtomic, state.lastSnapshot.decimals, symbol),
        )
      : copy.UNAVAILABLE
  }
  const figure = capacityAmount(state.snapshot.availableAtomic, state.snapshot.decimals, symbol)
  return state.status === "stale" ? copy.notCurrent(figure) : figure
}

function refillText(estimate: { status: string; seconds?: bigint }): string {
  if (estimate.status === "none") return copy.NO_AUTOMATIC_REFILL
  if (estimate.status === "supported" && estimate.seconds !== undefined) {
    const minutes = (estimate.seconds + 59n) / 60n
    return estimate.seconds < 60n
      ? copy.REFILL_UNDER_A_MINUTE
      : copy.refillInMinutes(minutes.toString())
  }
  return copy.REFILLS_CONTINUOUSLY
}

export function fundingCapacityView(input: FundingCapacityInput): FundingCapacityView {
  const { eligibility, mode, symbol } = input
  const blocked = (
    statusText: string,
    detailText?: string,
    offerRetry = true,
  ): FundingCapacityView => ({
    tone: "blocked",
    statusText,
    detailText,
    canFund: false,
    offerRetry,
  })

  if (input.unknownCapacity === "proceed" && capacityFinding(eligibility) === "unknown") {
    return { tone: "ok", canFund: true, offerRetry: false }
  }

  switch (eligibility.kind) {
    case "checking":
      return { tone: "checking", canFund: false, offerRetry: false }
    case "stale":
      if (eligibility.reason === "age") return blocked(copy.CAPACITY_AGED)
      if (eligibility.head.cause === "old") {
        return blocked(copy.CAPACITY_OLD_HEAD, copy.CHECK_DEVICE_CLOCK)
      }
      return blocked(
        eligibility.head.cause === "stalled"
          ? copy.CAPACITY_STALLED_HEAD
          : copy.CAPACITY_BEHIND_HEAD,
        copy.CHECK_AGAIN_SOON,
      )
    case "unavailable":
      return blocked(copy.CAPACITY_UNAVAILABLE)
    case "unsupported":
      return blocked(copy.CAPACITY_NOT_CHECKABLE, undefined, false)
    case "exceeds-operation-cap":
      // The amount form names this limit; refill cannot help, so nothing is added here.
      return { tone: "blocked", canFund: false, offerRetry: false }
    case "amount-unknown": {
      if (eligibility.zero) {
        return {
          tone: "warn",
          statusText: copy.CAPACITY_NONE,
          canFund: false,
          offerRetry: true,
        }
      }
      if (mode !== "address" && !input.exactCredit) {
        return blocked(copy.capacityNotCheckableFor(input.sentSymbol), undefined, false)
      }
      return eligibility.low
        ? { tone: "warn", statusText: copy.CAPACITY_LOW, canFund: false, offerRetry: false }
        : { tone: "ok", canFund: false, offerRetry: false }
    }
    case "exceeds-ceiling":
      return {
        ...blocked(copy.OVER_CEILING, undefined, false),
        availableAmount: useAvailable(
          input,
          eligibility.snapshot.availableAtomic,
          eligibility.snapshot.decimals,
        ),
      }
    case "exceeds-available": {
      const { snapshot } = eligibility
      const needs = capacityAmount(eligibility.requiredAtomic, snapshot.decimals, symbol)
      const available = capacityAmount(snapshot.availableAtomic, snapshot.decimals, symbol)
      return {
        ...blocked(
          copy.capacityNeeds(mode === "fixed" ? "payment" : "deposit", needs, available),
          refillText(eligibility.estimate),
        ),
        availableAmount: useAvailable(input, snapshot.availableAtomic, snapshot.decimals),
      }
    }
    case "fits":
      return eligibility.low
        ? {
            tone: "warn",
            statusText: copy.CAPACITY_FITS,
            detailText: copy.CAPACITY_LOW,
            canFund: true,
            offerRetry: false,
          }
        : { tone: "ok", statusText: copy.CAPACITY_FITS, canFund: true, offerRetry: false }
  }
}

/** A smaller amount the user can pick, only where the entered amount is exactly what the portal credits. */
function useAvailable(input: FundingCapacityInput, availableAtomic: bigint, decimals: number) {
  if (input.mode !== "editable" || !input.exactCredit) return undefined
  const atomic = floorToTypeable(availableAtomic, decimals)
  if (atomic <= 0n || atomic < (input.minimumAtomic ?? 1n)) return undefined
  return formatUnits(atomic, decimals)
}
