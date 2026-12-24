// @vitest-environment node
/** Whether the allowance proves a sponsored action cannot be sent. An empty allowance that renews proves nothing. */
import { describe, expect, it } from "vitest"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { deriveAllowanceState } from "../../../src/core/sponsorship/allowanceState"
import type { AllowanceSnapshot } from "../../../src/core/sponsorship/allowanceStore"
import { allowanceProvesBlock } from "../../../src/engine/sponsorship/allowanceBlock"

type Ready = Extract<AllowanceSnapshot, { status: "ready" }>

const AZTEC = 10n ** 18n

const ready = (over: Partial<ClaimFpcAllowance>): Ready => {
  const allowance = {
    subscribed: true,
    spendable: 0n,
    allowance: 500n * AZTEC,
    refillPeriod: 86_400,
    ...over,
  }
  return {
    status: "ready",
    read: { fpcAddress: "0xf9c", railId: 1, payer: "alice", allowance },
    state: deriveAllowanceState(allowance),
    refreshing: false,
  }
}

describe("allowanceProvesBlock", () => {
  it("proves the block only on a fresh read of an empty allowance on a rail that never renews", () => {
    expect(allowanceProvesBlock(ready({ refillPeriod: 0 }))).toBe(true)
  })

  it.each([
    ["while a new read is running", { refreshing: true }],
    ["after a failed re-read", { error: new Error("PXE down") }],
  ])("does not prove it on a cached refusal %s", (_, over) => {
    expect(allowanceProvesBlock({ ...ready({ refillPeriod: 0 }), ...over })).toBe(false)
  })

  it.each<[string, AllowanceSnapshot]>([
    ["an empty allowance that renews", ready({})],
    ["AZTEC left", ready({ spendable: 3n * AZTEC })],
    ["AZTEC left on a rail that never renews", ready({ spendable: 3n * AZTEC, refillPeriod: 0 })],
    ["a new account", ready({ subscribed: false })],
    ["a failed read", { status: "unavailable", error: new Error("x") }],
    ["a pending read", { status: "loading" }],
  ])("lets through %s", (_, snapshot) => {
    expect(allowanceProvesBlock(snapshot)).toBe(false)
  })
})
