// hermes-check: skipped until S9 -- ZKM-2271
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

export type FundingMode = "editable" | "fixed" | "address"

export interface FundingCapacityInput {
  eligibility: CapacityEligibility
  mode: FundingMode
  symbol: string
  sentSymbol: string
  exactCredit: boolean
  minimumAtomic?: bigint
  unknownCapacity?: UnknownCapacityPolicy
}

export interface FundingCapacityView {
  tone: "ok" | "warn" | "blocked" | "checking"
  statusText?: string
  detailText?: string
  canFund: boolean
  offerRetry: boolean
  availableAmount?: string
}

export function capacityAmount(atomic: bigint, decimals: number, symbol: string): string {
  if (countsInOwnUnits(symbol)) return assetFigure(atomic, decimals, symbol)
  const cents =
    decimals > 2 ? atomic / 10n ** BigInt(decimals - 2) : atomic * 10n ** BigInt(2 - decimals)
  const whole = (cents / 100n).toLocaleString("en-US")
  const fraction = (cents % 100n).toString().padStart(2, "0").replace(/0+$/, "")
  return `${fraction ? `${whole}.${fraction}` : whole} ${symbol}`
}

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

function useAvailable(input: FundingCapacityInput, availableAtomic: bigint, decimals: number) {
  if (input.mode !== "editable" || !input.exactCredit) return undefined
  const atomic = floorToTypeable(availableAtomic, decimals)
  if (atomic <= 0n || atomic < (input.minimumAtomic ?? 1n)) return undefined
  return formatUnits(atomic, decimals)
}
