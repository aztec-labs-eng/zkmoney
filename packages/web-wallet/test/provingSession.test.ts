/**
 * The proving overlay's state. Progress arrives as milestones and never as a fraction, from two
 * sources — the flow's own stages and the prover's emitter — so what is pinned here is that the
 * bar sits only on a milestone one of them reported, and never walks backwards.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  advanceProvingSession,
  endProvingSession,
  getProvingSession,
  startProvingSession,
} from "../src/features/proving/provingSession"

const percent = () => getProvingSession()?.percent

describe("provingSession", () => {
  afterEach(() => endProvingSession())

  it("opens where the hand-off happens, not at an empty bar", () => {
    startProvingSession("withdraw")

    // The flow hands off at `signing-end`, by which point it has already reported `proving`.
    expect(percent()).toBe(45)
    expect(getProvingSession()?.flow).toBe("withdraw")
  })

  it("steps through the stages the withdraw flow reports after the hand-off", () => {
    startProvingSession("withdraw")
    const seen = ["submitting", "mining"].map((stage) => {
      advanceProvingSession(stage)
      return percent()
    })

    expect(seen).toEqual([75, 90])
  })

  it("takes the prover's own milestones off the emitter, not just the flow's stages", () => {
    startProvingSession("withdraw")
    // `mining` is the one stage the web prover emits; without this the bar never left 45%.
    provingProgress.emitStageStart(ProvingStage.Mining)

    expect(percent()).toBe(90)
  })

  it("stops listening once the flow settles, so a later proof cannot raise the sheet", () => {
    startProvingSession("withdraw")
    endProvingSession()
    provingProgress.emitStageStart(ProvingStage.Mining)

    expect(getProvingSession()).toBeUndefined()
  })

  it("never walks backwards when a stage lands late or out of order", () => {
    startProvingSession("send")
    advanceProvingSession("submitting")
    expect(percent()).toBe(75)

    advanceProvingSession("proving")
    advanceProvingSession("resolving")
    expect(percent()).toBe(75)
  })

  it("ignores a stage it has no milestone for instead of blanking the bar", () => {
    startProvingSession("send")
    advanceProvingSession("submitting")
    advanceProvingSession("not-a-stage")

    expect(percent()).toBe(75)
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
