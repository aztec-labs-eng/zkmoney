/**
 * The proving overlay's state. The prover reports four milestones and no fraction, so what is
 * pinned here is that the bar only ever sits on one of those milestones and never walks backwards.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  advanceProvingSession,
  endProvingSession,
  getProvingSession,
  startProvingSession,
} from "../src/features/proving/provingSession"

const percent = () => getProvingSession()?.percent

describe("provingSession", () => {
  afterEach(() => endProvingSession())

  it("opens on the first milestone rather than an empty bar", () => {
    startProvingSession("withdraw")

    // The flow hands off once proving is already under way, so zero would understate it.
    expect(percent()).toBe(15)
    expect(getProvingSession()?.flow).toBe("withdraw")
  })

  it("steps through the stages the prover reports", () => {
    startProvingSession("withdraw")
    const seen = ["simulating", "witgen", "proving", "mining"].map((stage) => {
      advanceProvingSession(stage)
      return percent()
    })

    expect(seen).toEqual([15, 40, 70, 90])
  })

  it("never walks backwards when a stage lands late or out of order", () => {
    startProvingSession("send")
    advanceProvingSession("proving")
    expect(percent()).toBe(70)

    advanceProvingSession("witgen")
    advanceProvingSession("simulating")
    expect(percent()).toBe(70)
  })

  it("ignores a stage it has no milestone for instead of blanking the bar", () => {
    startProvingSession("send")
    advanceProvingSession("proving")
    advanceProvingSession("not-a-stage")

    expect(percent()).toBe(70)
  })

  it("reports nothing once the flow settles, so the overlay cannot stick", () => {
    startProvingSession("withdraw")
    endProvingSession()
    expect(getProvingSession()).toBeUndefined()

    // A stage landing after the flow settled must not resurrect the sheet.
    advanceProvingSession("mining")
    expect(getProvingSession()).toBeUndefined()
  })

  it("carries a cancel only when the flow offered one", () => {
    const onCancel = vi.fn()
    startProvingSession("withdraw", onCancel)
    getProvingSession()!.onCancel!()
    expect(onCancel).toHaveBeenCalledOnce()

    startProvingSession("send")
    expect(getProvingSession()!.onCancel).toBeUndefined()
  })
})
