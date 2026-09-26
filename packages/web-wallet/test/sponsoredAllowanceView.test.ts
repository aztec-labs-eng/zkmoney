/**
 * What the wallet says about the sponsored-transaction allowance. Each state reads differently, a
 * renewal time appears only when the summary supplies one, and nothing calls the allowance daily or
 * a limit on funds.
 */
import { describe, expect, it } from "vitest"
import { deriveAllowanceState, type AllowanceSnapshot } from "@obsidion/front-core"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import {
  ALLOWANCE_SCOPE,
  allowanceView,
  formatPeriod,
  formatWait,
  sponsoredActionBlock,
} from "../src/features/allowance/allowanceView"

const ready = (allowance: ClaimFpcAllowance, observedAtMs = 0): AllowanceSnapshot => ({
  status: "ready",
  scope: "alice|sandbox",
  read: { fpcAddress: "0xf9c", railId: 1, allowance },
  state: deriveAllowanceState(allowance),
  observedAtMs,
  refreshing: false,
})

const summary = (over: Partial<ClaimFpcAllowance>): ClaimFpcAllowance =>
  ({
    source: "summary",
    subscribed: true,
    uses: 0,
    maxTx: 100,
    refillPeriod: 86_400,
    nextUses: 0,
    renewsAt: 60_000,
    spendable: false,
    available: 0,
    anchor: { blockNumber: 1, timestamp: 50_000 },
    ...over,
  } as ClaimFpcAllowance)

const legacy = (over: Partial<ClaimFpcAllowance>): ClaimFpcAllowance =>
  ({
    source: "legacy",
    subscribed: true,
    uses: 0,
    maxTx: 100,
    refillPeriod: 86_400,
    ...over,
  } as ClaimFpcAllowance)

describe("allowanceView", () => {
  it("gives every state its own reading", () => {
    const views = [
      allowanceView(ready(summary({ subscribed: false, renewsAt: undefined })), 0),
      allowanceView(ready(summary({ uses: 5, nextUses: 5, spendable: true, available: 5 })), 0),
      allowanceView(ready(summary({ spendable: true, available: 100 })), 0),
      allowanceView(ready(summary({})), 0),
      allowanceView(ready(legacy({})), 0),
      allowanceView(ready(summary({ refillPeriod: 0, maxTx: 1, renewsAt: undefined })), 0),
      allowanceView({ status: "unavailable", scope: "alice|sandbox", error: new Error("x") }, 0),
      allowanceView({ status: "loading", scope: "alice|sandbox" }, 0),
    ]
    expect(views.map((view) => view.state)).toEqual([
      "not-subscribed",
      "available",
      "renews-on-next-action",
      "exhausted",
      "exhausted-renewal-unknown",
      "does-not-renew",
      "unavailable",
      "loading",
    ])
    expect(new Set(views.map((view) => view.status)).size).toBe(views.length)
    for (const view of views) expect(view.status).not.toMatch(/daily|midnight|every day/i)
  })

  it("shows the renewal wait from the read's anchor, and never a success on elapsed time", () => {
    const snapshot = ready(summary({}), 1_000)
    expect(allowanceView(snapshot, 1_000).status).toBe(
      "Next allowance eligible in about 2 h 47 min.",
    )
    expect(allowanceView(snapshot, 1_000 + 10_000_000).status).toBe(
      "Checking for your next allowance…",
    )
    expect(allowanceView(snapshot, 1_000 + 10_000_000).value).toBe("0")
  })

  it("says the renewal time is unavailable on an older ClaimFPC", () => {
    expect(allowanceView(ready(legacy({})), 0).status).toMatch(/^Renewal time unavailable\./)
  })

  it("names no renewal for a non-renewing allowance", () => {
    const view = allowanceView(
      ready(summary({ refillPeriod: 0, maxTx: 1, renewsAt: undefined })),
      0,
    )
    expect(view.status).toBe("This allowance does not renew.")
  })

  it("offers a retry only when the read failed", () => {
    expect(
      allowanceView({ status: "unavailable", scope: "a", error: new Error("x") }, 0).retry,
    ).toBe(true)
    expect(allowanceView(ready(summary({})), 0).retry).toBe(false)
  })

  it("explains the allowance counts transactions, not their value", () => {
    expect(ALLOWANCE_SCOPE).toMatch(/counts transactions, not their value/)
    expect(ALLOWANCE_SCOPE).toMatch(/Deposit and withdrawal limits are separate/)
    expect(ALLOWANCE_SCOPE.replace("zk.money", "")).not.toMatch(/money/i)
  })
})

describe("sponsoredActionBlock", () => {
  it("blocks only what the summary proves cannot be sponsored", () => {
    expect(sponsoredActionBlock(ready(summary({})), 0)).toMatch(
      /^No sponsored transactions left\. Next allowance eligible in about 2 h 47 min\./,
    )
    expect(
      sponsoredActionBlock(ready(summary({ refillPeriod: 0, maxTx: 1, renewsAt: undefined })), 0),
    ).toBe("No sponsored transactions left. This allowance does not renew.")
  })

  it("does not block on a cached refusal while a new read is running", () => {
    const cached = ready(summary({})) as Extract<AllowanceSnapshot, { status: "ready" }>
    expect(sponsoredActionBlock({ ...cached, refreshing: true }, 0)).toBeUndefined()
    expect(sponsoredActionBlock({ ...cached, refreshing: false }, 0)).toMatch(
      /^No sponsored transactions left\./,
    )
  })

  it("lets through a renewable zero, an unknown renewal, a failed read and a new account", () => {
    expect(
      sponsoredActionBlock(ready(summary({ spendable: true, available: 100 })), 0),
    ).toBeUndefined()
    expect(sponsoredActionBlock(ready(legacy({})), 0)).toBeUndefined()
    expect(
      sponsoredActionBlock({ status: "unavailable", scope: "a", error: new Error("x") }, 0),
    ).toBeUndefined()
    expect(
      sponsoredActionBlock(ready(summary({ subscribed: false, renewsAt: undefined })), 0),
    ).toBeUndefined()
  })
})

describe("formatting", () => {
  it("rounds a wait up to the minute", () => {
    expect(formatWait(59)).toBe("less than 1 min")
    expect(formatWait(60)).toBe("about 1 min")
    expect(formatWait(61)).toBe("about 2 min")
    expect(formatWait(3_600)).toBe("about 1 h")
    expect(formatWait(3_601)).toBe("about 1 h 1 min")
  })

  it("states a refill period plainly", () => {
    expect(formatPeriod(86_400)).toBe("24 hours")
    expect(formatPeriod(7 * 86_400)).toBe("7 days")
    expect(formatPeriod(3_600)).toBe("1 hour")
    expect(formatPeriod(90)).toBe("90 seconds")
  })
})
