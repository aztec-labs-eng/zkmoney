import { describe, expect, it } from "vitest"
import {
  deriveAllowanceState,
  type AllowanceSnapshot,
  type AllowanceUsage,
  type PortalCapacityState,
} from "@obsidion/front-core"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import {
  capacityFacts,
  productLimitFacts,
  sponsorshipFacts,
} from "@obsidion/wallet-features/limits/aboutLimitsFacts"
import { CAPACITY_LOW } from "@obsidion/wallet-features/limits/limitsCopy"
import { TX_AMOUNT_CAP } from "../../../../sdk/test/utils/constants"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const AZTEC = 10n ** 18n
const DAILY = 500n * AZTEC
const allowance = (overrides: Partial<ClaimFpcAllowance> = {}): ClaimFpcAllowance => ({
  subscribed: true,
  spendable: 0n,
  allowance: DAILY,
  refillPeriod: 86_400,
  ...overrides,
})

const ready = (read: ClaimFpcAllowance, usage?: AllowanceUsage): AllowanceSnapshot => ({
  status: "ready",
  read: { fpcAddress: "0xfpc", railId: 1, payer: "account", allowance: read, usage },
  state: deriveAllowanceState(read),
  refreshing: false,
})

describe("sponsorshipFacts", () => {
  it("maps a pending or failed read without inventing a state", () => {
    expect(sponsorshipFacts({ status: "loading" })).toEqual({ state: "loading" })
    expect(sponsorshipFacts({ status: "unavailable", error: new Error("rpc") })).toEqual({
      state: "unavailable",
    })
  })

  it("maps each allowance state, with the rail's configured allowance and renewal period", () => {
    expect(sponsorshipFacts(ready(allowance({ subscribed: false })))).toEqual({
      state: "not-subscribed",
      allowance: DAILY,
      refillPeriodSeconds: 86_400,
    })
    expect(sponsorshipFacts(ready(allowance({ spendable: 3n * AZTEC })))).toEqual({
      state: "available",
      available: 3n * AZTEC,
      allowance: DAILY,
      refillPeriodSeconds: 86_400,
    })
    // An empty allowance that renews waits for its refill: it is not spent for good.
    expect(sponsorshipFacts(ready(allowance()))).toEqual({
      state: "available",
      available: 0n,
      allowance: DAILY,
      refillPeriodSeconds: 86_400,
    })
    expect(sponsorshipFacts(ready(allowance({ refillPeriod: 0 })))).toEqual({ state: "spent" })
  })

  it("carries what spent the allowance, once its split is read", () => {
    const usage = { yours: 9n * AZTEC, depositAddresses: 4n * AZTEC }
    const held = sponsorshipFacts(ready(allowance({ spendable: 487n * AZTEC }), usage))
    expect(held).toMatchObject({ state: "available", usage })
    const spent = sponsorshipFacts(ready(allowance({ refillPeriod: 0 }), usage))
    expect(spent).toEqual({ state: "spent", usage })
  })
})

describe("capacityFacts", () => {
  const key = { chainId: 1, portal: "0xportal", token: DAI } as PortalCapacityState["key"]
  const snapshot = {
    chainId: 1,
    portal: "0xportal",
    token: DAI,
    decimals: 18,
    blockNumber: 9n,
    blockTimestamp: 1_000n,
    rateAtomicPerSecond: 5n,
    globalLimitAtomic: 50_000n * 10n ** 18n,
    availableAtomic: 1_234_567n * 10n ** 15n,
    txAmountCapAtomic: TX_AMOUNT_CAP,
  } as Extract<PortalCapacityState, { status: "fresh" }>["snapshot"]

  it("maps a read with its values and the funding panel's figure", () => {
    const fresh = capacityFacts({ status: "fresh", key, snapshot, fetchedAt: 42 }, "DAI")
    expect(fresh).toEqual({
      state: "fresh",
      observation: {
        available: snapshot.availableAtomic,
        ceiling: snapshot.globalLimitAtomic,
        ratePerSecond: 5n,
        decimals: 18,
        tokenSymbol: "DAI",
        observedAt: 42,
      },
      label: "1,234.56 DAI",
      notice: undefined,
      offerRetry: undefined,
    })
    const panel = { statusText: CAPACITY_LOW, offerRetry: false }
    expect(
      capacityFacts({ status: "fresh", key, snapshot, fetchedAt: 42 }, "DAI", panel),
    ).toMatchObject({ notice: CAPACITY_LOW, offerRetry: false })
    const stale = capacityFacts(
      { status: "stale", key, snapshot, fetchedAt: 42, reason: "age" },
      "DAI",
    )
    expect(stale.state).toBe("stale")
    expect(stale.label).toBe("1,234.56 DAI (not current)")
  })

  it("keeps a pending, failed or unsupported read free of amounts", () => {
    expect(capacityFacts(undefined, "DAI")).toEqual({ state: "loading" })
    expect(capacityFacts({ status: "loading", key }, "DAI")).toEqual({ state: "loading" })
    const failed = capacityFacts(
      {
        status: "unavailable",
        key,
        error: new Error("rpc"),
        lastSnapshot: snapshot,
        lastFetchedAt: 1,
      },
      "DAI",
    )
    expect(failed).toEqual({ state: "unavailable" })
    expect(
      capacityFacts({ status: "unsupported", key, reason: "token-mismatch", detail: "x" }, "DAI"),
    ).toEqual({ state: "unsupported" })
  })
})

describe("productLimitFacts", () => {
  it("caps a send, a deposit and a withdrawal at the public per-transaction limit", () => {
    const maximum = { maximumUsd: String(PUBLIC_TX_LIMIT_USD) }
    expect(productLimitFacts()).toEqual({ send: maximum, deposit: maximum, withdrawal: maximum })
  })
})
