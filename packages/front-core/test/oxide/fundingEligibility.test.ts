// @vitest-environment node
/**
 * What shared deposit capacity establishes about new funding, from real store states through the evaluator: each
 * eligibility's finding and gate, the last fresh snapshot a failed read keeps under `proceed`, and an address's bucket.
 */
import { describe, expect, it } from "vitest"
import type { PortalCapacitySnapshot } from "@obsidion/sdk"
import {
  capacityAllowsFunding,
  capacityFinding,
  fundingEligibility,
  targetEligibility,
  type UnknownCapacityPolicy,
} from "../../src/oxide/fundingEligibility"
import {
  evaluateCapacityEligibility,
  type RequiredCredit,
} from "../../src/oxide/portalCapacityEligibility"
import {
  createPortalCapacityStore,
  PortalCapacityReferenceError,
  type PortalCapacityState,
} from "../../src/oxide/portalCapacityStore"
import { chainDeps } from "./chainFactsDeps"

const DAI = 10n ** 18n
const TX_AMOUNT_CAP = 5166n * DAI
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
  txAmountCapAtomic: TX_AMOUNT_CAP,
  ...over,
})
const fresh = (over: Partial<PortalCapacitySnapshot> = {}): PortalCapacityState => ({
  status: "fresh",
  key,
  snapshot: snapshot(over),
  fetchedAt: NOW - 1_000,
})
const known = (whole: bigint, extra = 0n): Extract<RequiredCredit, { status: "known" }> => ({
  status: "known",
  atomic: whole * DAI + extra,
  token: key.token,
  decimals: 18,
})
const eligibilityFor = (state: PortalCapacityState, required: RequiredCredit) =>
  evaluateCapacityEligibility({ state, required, now: NOW })

const loading: PortalCapacityState = { status: "loading", key }
const aged: PortalCapacityState = {
  status: "stale",
  key,
  reason: "age",
  snapshot: snapshot({ availableAtomic: 0n }),
  fetchedAt: NOW - 40_000,
}
const clockAhead: PortalCapacityState = {
  status: "stale",
  key,
  reason: "head",
  head: { cause: "old", blockAgeMs: 3_600_000 },
  snapshot: snapshot({ availableAtomic: 0n }),
  fetchedAt: NOW - 1_000,
}
const failed: PortalCapacityState = {
  status: "unavailable",
  key,
  error: new Error("rpc"),
  failedAt: NOW,
  lastSnapshot: snapshot({ availableAtomic: 0n }),
  lastFetchedAt: NOW - 50_000,
}
/** A read whose reference L1 time failed for `reason`. */
const referenceFailed = (
  reason: ConstructorParameters<typeof PortalCapacityReferenceError>[0],
): PortalCapacityState => ({
  status: "unavailable",
  key,
  error: new PortalCapacityReferenceError(reason, "reference"),
  failedAt: NOW,
})
const unsupported: PortalCapacityState = {
  status: "unsupported",
  key,
  reason: "chain-mismatch",
  detail: "x",
}

describe("capacityFinding and capacityAllowsFunding", () => {
  const cases: [string, PortalCapacityState, RequiredCredit, string][] = [
    ["a fit", fresh(), known(10n), "fits"],
    ["a loading read", loading, known(10n), "unknown"],
    ["an aged read", aged, known(10n), "unknown"],
    ["a clock-ahead read", clockAhead, known(10n), "unknown"],
    ["a failed read", failed, known(10n), "unknown"],
    [
      "an unknown credit and a low bucket",
      fresh({ availableAtomic: 1n }),
      { status: "unknown" },
      "unknown",
    ],
    [
      "an unknown credit and an empty bucket",
      fresh({ availableAtomic: 0n }),
      { status: "unknown" },
      "short",
    ],
    ["a shortfall", fresh(), known(2_000n), "short"],
    [
      "an amount above the ceiling",
      fresh({ globalLimitAtomic: 1_000n * DAI }),
      known(2_000n),
      "short",
    ],
    ["an amount above the transaction cap", fresh(), known(5166n, 1n), "short"],
    ["a chain mismatch", unsupported, known(10n), "unsupported"],
    [
      "a node that follows another chain",
      referenceFailed("chain-mismatch"),
      known(10n),
      "unsupported",
    ],
    ["a node that has not synced L1", referenceFailed("unsynced"), known(10n), "unknown"],
    [
      "a portal without capacity getters",
      { status: "unsupported", key, reason: "no-capacity-getters", detail: "x" },
      known(10n),
      "unknown",
    ],
  ]

  it.each(cases)("classifies %s", (_case, state, required, finding) => {
    expect(capacityFinding(eligibilityFor(state, required))).toBe(finding)
  })

  it.each(cases)(
    "under hold, allows funding for %s only when it fits",
    (_case, state, required) => {
      const eligibility = eligibilityFor(state, required)
      expect(capacityAllowsFunding(eligibility, "hold")).toBe(eligibility.kind === "fits")
    },
  )

  it("allows a deposit that fits a low bucket, and marks the bucket low", () => {
    const low = eligibilityFor(fresh({ availableAtomic: 100n * DAI }), known(10n))
    expect(low).toMatchObject({ kind: "fits", low: true })
    expect(capacityAllowsFunding(low, "hold")).toBe(true)
    const full = eligibilityFor(fresh({ availableAtomic: 50_000n * DAI }), known(10n))
    expect(full).toMatchObject({ kind: "fits", low: false })
  })

  it("refuses a deposit over the transaction cap under both policies, even with a full bucket", () => {
    const over = eligibilityFor(fresh({ availableAtomic: 50_000n * DAI }), known(5166n, 1n))
    expect(over).toEqual({
      kind: "exceeds-operation-cap",
      requiredAtomic: TX_AMOUNT_CAP + 1n,
      txAmountCap: TX_AMOUNT_CAP,
    })
    expect(capacityAllowsFunding(over, "hold")).toBe(false)
    expect(capacityAllowsFunding(over, "proceed")).toBe(false)
    expect(eligibilityFor(fresh({ availableAtomic: 50_000n * DAI }), known(5166n)).kind).toBe(
      "fits",
    )
  })
})

describe("fundingEligibility", () => {
  /** A failed read after a snapshot fetched `age` ms ago. */
  const failedAfter = (
    over: Partial<PortalCapacitySnapshot>,
    lastWasFresh = true,
    age = 1_000,
  ): PortalCapacityState => ({
    status: "unavailable",
    key,
    error: new Error("rpc"),
    failedAt: NOW,
    lastSnapshot: snapshot(over),
    lastFetchedAt: NOW - age,
    lastWasFresh,
  })
  const funding = (
    state: PortalCapacityState,
    required: RequiredCredit,
    unknownCapacity?: UnknownCapacityPolicy,
  ) => fundingEligibility({ state, required, now: NOW, unknownCapacity })

  it("under proceed, keeps a current shortfall, empty bucket or mismatch that a failed read follows", () => {
    expect(funding(failedAfter({}), known(2_000n), "proceed")).toMatchObject({
      kind: "exceeds-available",
      shortfallAtomic: 1_500n * DAI,
    })
    expect(
      funding(failedAfter({ availableAtomic: 0n }), { status: "unknown" }, "proceed"),
    ).toMatchObject({ kind: "amount-unknown", zero: true })
    expect(
      funding(failedAfter({ globalLimitAtomic: 1_000n * DAI }), known(2_000n), "proceed").kind,
    ).toBe("exceeds-ceiling")
    expect(funding(failedAfter({ decimals: 6 }), known(10n), "proceed").kind).toBe("unsupported")
  })

  it("under proceed, leaves a failed read unknown when its last snapshot fits, is no longer current, or was not published fresh", () => {
    const unknown = [
      funding(failedAfter({}), known(10n), "proceed"),
      funding(failedAfter({ availableAtomic: 1n }), { status: "unknown" }, "proceed"),
      funding(failedAfter({}, true, 30_000), known(2_000n), "proceed"),
      funding(failedAfter({}, false), known(2_000n), "proceed"),
    ]
    for (const eligibility of unknown) {
      expect(eligibility.kind).toBe("unavailable")
      expect(capacityAllowsFunding(eligibility, "proceed")).toBe(true)
    }
  })

  it("under hold, is the plain evaluation", () => {
    for (const policy of [undefined, "hold"] as const) {
      expect(funding(failedAfter({}), known(2_000n), policy)).toEqual(
        eligibilityFor(failedAfter({}), known(2_000n)),
      )
    }
  })
})

describe("targetEligibility", () => {
  const store = (available: bigint) =>
    createPortalCapacityStore(key, {
      read: async () =>
        snapshot({
          availableAtomic: available,
          blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
        }),
      query: chainDeps().query,
    })

  it("keeps the target's own reason while no bucket is named", () => {
    const unknown = { kind: "checking" } as const
    expect(targetEligibility({ unknown }, known(1n))).toBe(unknown)
  })

  it("is checking until the bucket has a state", () => {
    expect(targetEligibility({}, known(1n))).toEqual({ kind: "checking" })
    expect(targetEligibility({ store: store(0n) }, known(1n))).toEqual({ kind: "checking" })
  })

  it("evaluates the amount against the bucket's state, the transaction cap first", async () => {
    const bucket = store(500n * DAI)
    const target = { store: bucket, state: await bucket.refresh() }
    expect(targetEligibility(target, known(10n))).toMatchObject({ kind: "fits", low: true })
    expect(targetEligibility(target, known(2_000n)).kind).toBe("exceeds-available")
    expect(targetEligibility(target, known(5166n, 1n)).kind).toBe("exceeds-operation-cap")
  })
})
