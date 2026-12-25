import { describe, expect, it } from "vitest"
import { formatUnits, parseUnits } from "viem"
import {
  deriveAllowanceState,
  type AllowanceSnapshot,
  type PortalCapacityState,
} from "@obsidion/front-core"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
import {
  capacityFacts,
  productLimitFacts,
  sponsorshipFacts,
} from "@obsidion/wallet-features/limits/aboutLimitsFacts"
import { CAPACITY_LOW } from "@obsidion/wallet-features/limits/limitsCopy"
import { DEMO_TX_AMOUNT_CAP } from "../../../src/dev/fakeL1Rpc"
import { VERIFIED_ROUTES } from "../../support/verifiedDeployment"

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const allowance = (overrides: Partial<ClaimFpcAllowance> = {}): ClaimFpcAllowance => ({
  subscribed: true,
  uses: 0,
  maxTx: 100,
  refillPeriod: 86_400,
  ...overrides,
})

const ready = (read: ClaimFpcAllowance): AllowanceSnapshot => ({
  status: "ready",
  read: { fpcAddress: "0xfpc", railId: 1, payer: "account", allowance: read },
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
      maxTx: 100,
      renews: true,
      refillPeriodSeconds: 86_400,
    })
    expect(sponsorshipFacts(ready(allowance({ uses: 3 })))).toEqual({
      state: "available",
      uses: 3,
      maxTx: 100,
      renews: true,
      refillPeriodSeconds: 86_400,
    })
    expect(sponsorshipFacts(ready(allowance()))).toEqual({
      state: "renewal-unknown",
      maxTx: 100,
      refillPeriodSeconds: 86_400,
    })
    expect(sponsorshipFacts(ready(allowance({ refillPeriod: 0 })))).toEqual({ state: "spent" })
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
    txAmountCapAtomic: DEMO_TX_AMOUNT_CAP,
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
  const maximum = { maximumUsd: String(PUBLIC_TX_LIMIT_USD) }
  const published = parseUnits(maximum.maximumUsd, DEFAULT_DECIMALS)

  it("caps a send, a deposit and a withdrawal at the public per-transaction limit", () => {
    expect(productLimitFacts()).toEqual({ send: maximum, deposit: maximum, withdrawal: maximum })
  })

  it("raises only the operation a verified ceiling is for", () => {
    const tier = BigInt(VERIFIED_ROUTES.bridge.verification.depositLimit)
    const verified = { maximumUsd: formatUnits(tier, DEFAULT_DECIMALS) }
    expect(productLimitFacts(undefined, { atomic: tier, raised: true })).toEqual({
      send: maximum,
      deposit: maximum,
      withdrawal: { ...verified, raised: true },
    })
    expect(productLimitFacts(verified.maximumUsd)).toEqual({
      send: maximum,
      deposit: verified,
      withdrawal: maximum,
    })
  })

  it("raises nothing for a withdrawal limit that is not over the published one", () => {
    const { withdrawal } = productLimitFacts(undefined, { atomic: published, raised: false })
    expect(withdrawal).toEqual({ ...maximum, raised: false })
  })

  it("has no withdrawal figure while its limit is unread", () => {
    expect(productLimitFacts(undefined, "unread")).toEqual({ send: maximum, deposit: maximum })
  })
})
