import { describe, expect, it } from "vitest"
import { deriveAllowanceState, type AllowanceSnapshot } from "@obsidion/front-core"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { productLimitFacts, sponsorshipFacts } from "../src/features/limits/aboutLimitsFacts"
import { aboutLimitsView } from "../src/features/limits/aboutLimitsView"
import * as copy from "../src/features/limits/limitsCopy"

describe("productLimitFacts", () => {
  it("states the published maximum for each operation", () => {
    expect(productLimitFacts()).toEqual({
      deposit: { maximumUsd: "2500" },
      withdrawal: { maximumUsd: "2500" },
      send: { maximumUsd: "2500" },
    })
  })
})

const allowance = (overrides: Partial<ClaimFpcAllowance> = {}): ClaimFpcAllowance => ({
  subscribed: true,
  uses: 0,
  maxTx: 100,
  refillPeriod: 86_400,
  ...overrides,
})

const ready = (read: ClaimFpcAllowance): AllowanceSnapshot => ({
  status: "ready",
  scope: "account|sandbox",
  read: { fpcAddress: "0xfpc", railId: 1, allowance: read },
  state: deriveAllowanceState(read),
  refreshing: false,
})

describe("sponsorshipFacts", () => {
  it("maps a pending or failed read without inventing a state", () => {
    expect(sponsorshipFacts({ status: "signed-out" })).toEqual({ state: "loading" })
    expect(sponsorshipFacts({ status: "loading", scope: "s" })).toEqual({ state: "loading" })
    expect(
      sponsorshipFacts({ status: "unavailable", scope: "s", error: new Error("rpc") }),
    ).toEqual({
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

  it("states the renewal period, not a renewal time, for a stored zero that may renew", () => {
    const view = aboutLimitsView({
      product: {},
      sponsorship: sponsorshipFacts(ready(allowance())),
    }).sponsorship
    expect(view.status?.text).toBe(copy.SPONSORSHIP_STATUS.renewalUnknown)
    expect(view.rows.find((row) => row.label === copy.SPONSORSHIP_ROW.renews)?.value).toBe(
      copy.renewsAfter("24 hours", "the last renewal"),
    )
  })
})
