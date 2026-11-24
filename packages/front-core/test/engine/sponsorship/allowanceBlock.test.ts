// @vitest-environment node
/** Whether the allowance proves a sponsored action cannot be sent. A stored zero that may renew proves nothing. */
import { describe, expect, it } from "vitest"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { deriveAllowanceState } from "../../../src/core/sponsorship/allowanceState"
import type { AllowanceSnapshot } from "../../../src/core/sponsorship/allowanceStore"
import { allowanceProvesBlock } from "../../../src/engine/sponsorship/allowanceBlock"

type Ready = Extract<AllowanceSnapshot, { status: "ready" }>

const ready = (over: Partial<ClaimFpcAllowance>): Ready => {
  const allowance = { subscribed: true, uses: 0, maxTx: 100, refillPeriod: 86_400, ...over }
  return {
    status: "ready",
    read: { fpcAddress: "0xf9c", railId: 1, payer: "alice", allowance },
    state: deriveAllowanceState(allowance),
    refreshing: false,
  }
}

describe("allowanceProvesBlock", () => {
  it("proves the block only on a fresh stored zero on a rail that never renews", () => {
    expect(allowanceProvesBlock(ready({ maxTx: 1, refillPeriod: 0 }))).toBe(true)
  })

  it.each([
    ["while a new read is running", { refreshing: true }],
    ["after a failed re-read", { error: new Error("PXE down") }],
  ])("does not prove it on a cached refusal %s", (_, over) => {
    expect(allowanceProvesBlock({ ...ready({ maxTx: 1, refillPeriod: 0 }), ...over })).toBe(false)
  })

  it("lets through a zero that may renew, uses left, a new account, and a failed or pending read", () => {
    expect(allowanceProvesBlock(ready({}))).toBe(false)
    expect(allowanceProvesBlock(ready({ uses: 3 }))).toBe(false)
    expect(allowanceProvesBlock(ready({ subscribed: false }))).toBe(false)
    expect(allowanceProvesBlock({ status: "unavailable", error: new Error("x") })).toBe(false)
    expect(allowanceProvesBlock({ status: "loading" })).toBe(false)
  })
})
