import { afterEach, describe, expect, it } from "vitest"
import {
  provingProgress,
  type ProvingProgressEvent,
  type ProvingStage,
} from "./index.js"

afterEach(() => {
  provingProgress.removeAllListeners()
})

describe("provingProgress singleton", () => {
  it("accepts the four expected stage literals at compile time", () => {
    const stages: ProvingStage[] = ["simulating", "witness-generation", "proving", "mining"]
    expect(stages).toHaveLength(4)
  })

  it("emitStageStart fires stage-start with payload shape", () => {
    const events: ProvingProgressEvent[] = []
    provingProgress.on("stage-start", (e: ProvingProgressEvent) => events.push(e))
    provingProgress.emitStageStart("simulating")
    expect(events).toHaveLength(1)
    expect(events[0]?.stage).toBe("simulating")
    expect(typeof events[0]?.startTime).toBe("number")
  })

  it("emitStageComplete fires stage-complete with stage payload", () => {
    const events: { stage: ProvingStage }[] = []
    provingProgress.on("stage-complete", (e: { stage: ProvingStage }) => events.push(e))
    provingProgress.emitStageComplete("mining")
    expect(events).toEqual([{ stage: "mining" }])
  })

  it("emitReset fires reset listener", () => {
    let called = 0
    provingProgress.on("reset", () => called++)
    provingProgress.emitReset()
    expect(called).toBe(1)
  })

  it("off(event, handler) removes a specific listener", () => {
    let called = 0
    const handler = () => called++
    provingProgress.on("stage-start", handler)
    provingProgress.off("stage-start", handler)
    provingProgress.emitStageStart("proving")
    expect(called).toBe(0)
  })

  it("removeAllListeners() clears every subscription", () => {
    let a = 0
    let b = 0
    provingProgress.on("stage-start", () => a++)
    provingProgress.on("stage-complete", () => b++)
    provingProgress.removeAllListeners()
    provingProgress.emitStageStart("simulating")
    provingProgress.emitStageComplete("simulating")
    expect(a).toBe(0)
    expect(b).toBe(0)
  })

  it("zero-listener emit is a no-op", () => {
    expect(() => provingProgress.emitStageStart("witness-generation")).not.toThrow()
    expect(() => provingProgress.emitReset()).not.toThrow()
  })
})
