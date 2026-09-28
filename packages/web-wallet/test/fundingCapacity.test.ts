/**
 * The capacity copy and gate for each eligibility, derived from real store states through 1146's evaluator, so the
 * wording follows the contract rather than a hand-written eligibility.
 */
import { describe, expect, it } from "vitest"
import {
  evaluateCapacityEligibility,
  type PortalCapacityState,
  type RequiredCredit,
} from "@obsidion/front-core"
import { SOURCE_OPERATION_CAP, type PortalCapacitySnapshot } from "@obsidion/sdk"
import {
  CAPACITY_CHECKING,
  CAPACITY_FITS,
  CAPACITY_LOW,
  CAPACITY_UNAVAILABLE,
  capacityAmount,
  capacityStateLabel,
  fundingCapacityView,
  type FundingMode,
} from "../src/features/deposit/fundingCapacity"

const DAI = 10n ** 18n
const NOW = 1_800_000_000_000
const key = {
  chainId: 1,
  portal: "0x1111111111111111111111111111111111111111",
  token: "0x2222222222222222222222222222222222222222",
} as const
const snapshot = (over: Partial<PortalCapacitySnapshot> = {}): PortalCapacitySnapshot => ({
  chainId: 1,
  portal: key.portal,
  token: key.token,
  decimals: 18,
  blockNumber: 10n,
  blockTimestamp: BigInt(NOW / 1000),
  rateAtomicPerSecond: (50_000n * DAI) / 86_400n,
  globalLimitAtomic: 50_000n * DAI,
  availableAtomic: 500n * DAI,
  ...over,
})
const fresh = (over: Partial<PortalCapacitySnapshot> = {}): PortalCapacityState => ({
  status: "fresh",
  key,
  snapshot: snapshot(over),
  fetchedAt: NOW - 1_000,
})
const known = (whole: bigint, extra = 0n): RequiredCredit => ({
  status: "known",
  atomic: whole * DAI + extra,
  token: key.token,
  decimals: 18,
})

function view(
  state: PortalCapacityState,
  required: RequiredCredit,
  mode: FundingMode = "editable",
  exactCredit = true,
) {
  const eligibility = evaluateCapacityEligibility({
    state,
    required,
    operationCap: SOURCE_OPERATION_CAP,
    now: NOW,
  })
  return fundingCapacityView({
    eligibility,
    mode,
    symbol: "DAI",
    sentSymbol: exactCredit ? "DAI" : "USDC",
    exactCredit,
    minimumAtomic: DAI,
  })
}

describe("fundingCapacityView", () => {
  it("blocks 2,000 against 500 available, names both, and offers the available amount", () => {
    const v = view(fresh(), known(2_000n))
    expect(v.canFund).toBe(false)
    expect(v.statusText).toBe("This deposit needs 2,000 DAI; 500 DAI is available now.")
    expect(v.detailText).toBe("Capacity refills continuously. Check again later.")
    expect(v.availableAmount).toBe("500")
    expect(v.offerRetry).toBe(true)
  })

  it("fits at exactly the available amount and blocks one base unit above", () => {
    expect(view(fresh(), known(500n))).toMatchObject({ canFund: true, statusText: CAPACITY_FITS })
    expect(view(fresh(), known(500n, 1n)).canFund).toBe(false)
  })

  it("says nothing about time when the portal does not refill", () => {
    const v = view(fresh({ rateAtomicPerSecond: 0n }), known(2_000n))
    expect(v.detailText).toBe("No automatic refill is configured.")
  })

  it("keeps a fixed amount and offers no smaller one", () => {
    const v = view(fresh(), known(2_000n), "fixed")
    expect(v.statusText).toBe("This payment needs 2,000 DAI; 500 DAI is available now.")
    expect(v.availableAmount).toBeUndefined()
  })

  it("does not offer an available amount below the form minimum", () => {
    expect(view(fresh({ availableAtomic: DAI / 2n }), known(2n)).availableAmount).toBeUndefined()
  })

  it("rounds the available amount down to what can be typed", () => {
    const v = view(fresh({ availableAtomic: 12n * DAI + 345n * 10n ** 15n }), known(20n))
    expect(v.availableAmount).toBe("12.34")
  })

  it("blocks an amount above the bucket ceiling with no wait estimate", () => {
    const v = view(fresh({ globalLimitAtomic: 1_000n * DAI }), known(2_000n))
    expect(v.statusText).toMatch(/can't fit the network's deposit capacity, even when it is full/)
    expect(v.detailText).toBeUndefined()
    expect(v.offerRetry).toBe(false)
  })

  it("warns generically when capacity is low, without counting deposits", () => {
    const low = fresh({ availableAtomic: 1_000n * DAI })
    expect(view(low, known(100n))).toMatchObject({
      canFund: true,
      tone: "warn",
      statusText: CAPACITY_FITS,
      detailText: CAPACITY_LOW,
    })
    expect(view(low, { status: "unknown" }, "address").statusText).toBe(CAPACITY_LOW)
  })

  it("blocks a conversion route whose credit is unknown, even with a full bucket", () => {
    const v = view(
      fresh({ availableAtomic: 50_000n * DAI }),
      { status: "unknown" },
      "editable",
      false,
    )
    expect(v.canFund).toBe(false)
    expect(v.statusText).toBe("Capacity can't be checked for USDC deposits right now.")
    expect(v.availableAmount).toBeUndefined()
  })

  it("adds nothing of its own above the operation cap; the amount form explains that limit", () => {
    const v = view(fresh(), {
      status: "known",
      atomic: SOURCE_OPERATION_CAP.sourceAtomic + 1n,
      token: key.token,
      decimals: 18,
    })
    expect(v.canFund).toBe(false)
    expect(v.statusText).toBeUndefined()
    expect(v.detailText).toBeUndefined()
  })

  it("pauses while loading, and never calls a stale or failed reading current", () => {
    const loadingState: PortalCapacityState = { status: "loading", key }
    expect(view(loadingState, known(10n))).toMatchObject({ tone: "checking", canFund: false })
    expect(capacityStateLabel(loadingState, "DAI")).toBe(CAPACITY_CHECKING)

    const agedState: PortalCapacityState = {
      status: "stale",
      key,
      reason: "age",
      snapshot: snapshot(),
      fetchedAt: NOW - 40_000,
    }
    expect(view(agedState, known(10n))).toMatchObject({ canFund: false, offerRetry: true })
    expect(capacityStateLabel(agedState, "DAI")).toBe("500 DAI (not current)")

    const failedState: PortalCapacityState = {
      status: "unavailable",
      key,
      error: new Error("rpc"),
      failedAt: NOW,
      lastSnapshot: snapshot(),
      lastFetchedAt: NOW - 50_000,
    }
    expect(view(failedState, known(10n))).toMatchObject({
      canFund: false,
      offerRetry: true,
      statusText: CAPACITY_UNAVAILABLE,
    })
    expect(capacityStateLabel(failedState, "DAI")).toBe("500 DAI (not current)")
  })

  it("points at the device clock when the block reads as old, without promising Retry fixes it", () => {
    const v = view(
      {
        status: "stale",
        key,
        reason: "head",
        head: { cause: "old", blockAgeMs: 3_600_000 },
        snapshot: snapshot(),
        fetchedAt: NOW - 1_000,
      },
      known(10n),
    )
    expect(v.canFund).toBe(false)
    expect(v.statusText).toBe("The capacity reading looks out of date.")
    expect(v.detailText).toMatch(/device's date and time/)
  })

  it("does not offer Retry for an unsupported deployment", () => {
    const v = view(
      { status: "unsupported", key, reason: "chain-mismatch", detail: "x" },
      known(10n),
    )
    expect(v).toMatchObject({ canFund: false, offerRetry: false })
  })
})

describe("capacity figures", () => {
  it("formats base units rounded down to cents, with grouping", () => {
    expect(capacityAmount(12_400n * DAI + 5n * 10n ** 17n, 18, "DAI")).toBe("12,400.5 DAI")
    expect(capacityAmount(999n, 18, "DAI")).toBe("0 DAI")
    expect(capacityAmount(1_234_567n, 6, "USDC")).toBe("1.23 USDC")
  })

  it("labels a missing state as checking", () => {
    expect(capacityStateLabel(undefined, "DAI")).toBe(CAPACITY_CHECKING)
  })
})
