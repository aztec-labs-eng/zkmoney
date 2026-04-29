import { afterEach, describe, expect, it } from "vitest"
import {
  ProvingStage,
  provingProgress,
  type ProvingProgressEvent,
} from "./index.js"

afterEach(() => {
  provingProgress.removeAllListeners()
})

describe("provingProgress singleton", () => {
  it("ProvingStage const exposes the four named stages", () => {
    expect(ProvingStage.Simulating).toBe("simulating")
    expect(ProvingStage.Witgen).toBe("witgen")
    expect(ProvingStage.Proving).toBe("proving")
    expect(ProvingStage.Mining).toBe("mining")
  })

  it("emitStageStart fires stage-start with payload shape", () => {
    const events: ProvingProgressEvent[] = []
    provingProgress.on("stage-start", (e: ProvingProgressEvent) => events.push(e))
    provingProgress.emitStageStart(ProvingStage.Simulating)
    expect(events).toHaveLength(1)
    expect(events[0]?.stage).toBe(ProvingStage.Simulating)
    expect(typeof events[0]?.startTime).toBe("number")
  })

  it("emitStageComplete fires stage-complete with stage payload", () => {
    const events: { stage: ProvingStage }[] = []
    provingProgress.on("stage-complete", (e: { stage: ProvingStage }) => events.push(e))
    provingProgress.emitStageComplete(ProvingStage.Mining)
    expect(events).toEqual([{ stage: ProvingStage.Mining }])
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
    provingProgress.emitStageStart(ProvingStage.Proving)
    expect(called).toBe(0)
  })

  it("removeAllListeners() clears every subscription", () => {
    let a = 0
    let b = 0
    provingProgress.on("stage-start", () => a++)
    provingProgress.on("stage-complete", () => b++)
    provingProgress.removeAllListeners()
    provingProgress.emitStageStart(ProvingStage.Simulating)
    provingProgress.emitStageComplete(ProvingStage.Simulating)
    expect(a).toBe(0)
    expect(b).toBe(0)
  })

  it("zero-listener emit is a no-op", () => {
    expect(() => provingProgress.emitStageStart(ProvingStage.Witgen)).not.toThrow()
    expect(() => provingProgress.emitReset()).not.toThrow()
  })
})
