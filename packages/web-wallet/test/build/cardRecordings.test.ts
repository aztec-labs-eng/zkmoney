// @vitest-environment node
import { describe, expect, it } from "vitest"
import { concatList, FINAL_HOLD_MS, frameDurations } from "../../e2e/card/compose"
import { scene, wrap } from "../../e2e/card/frames"
import { FLOWS, flowOf } from "../../e2e/card/sequences"

describe("the diagram timeline", () => {
  it("shows the actors until the first step, each step until the next, and the final frame after the video", () => {
    expect(frameDurations([1000, 1500, 4000], 6000)).toEqual([1000, 500, 2500, 2000, FINAL_HOLD_MS])
  })

  it("refuses steps out of order and a step after the end of the video", () => {
    expect(() => frameDurations([2000, 1000], 6000)).toThrow(/before the step before it/)
    expect(() => frameDurations([1000, 7000], 6000)).toThrow(/after the video ends/)
    expect(() => frameDurations([], 6000)).toThrow(/at least one step/)
  })

  it("leaves out a frame with no time, and repeats the last frame for its duration", () => {
    expect(concatList(["a.png", "b.png", "c.png"], [0, 1500, 250])).toBe(
      "file 'b.png'\nduration 1.500\nfile 'c.png'\nduration 0.250\nfile 'c.png'\n",
    )
  })
})

describe("the sequences", () => {
  it("give each step a unique id in its flow, and each arrow a target lane of the flow", () => {
    for (const flow of FLOWS) {
      const ids = flow.steps.map((step) => step.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const step of flow.steps) {
        expect(flow.lanes).toContain(step.from)
        if (step.kind !== "note") expect(flow.lanes).toContain(step.to)
      }
    }
  })

  it("fit each caption in the diagram of its flow", () => {
    for (const flow of FLOWS) {
      for (let upto = -1; upto < flow.steps.length; upto++)
        expect(() => scene(flow, upto)).not.toThrow()
    }
  })

  it("name the flow that is not there", () => {
    expect(() => flowOf("missing")).toThrow(/No card flow "missing"/)
  })

  it("break a caption at spaces", () => {
    expect(wrap("one two three four", 9)).toEqual(["one two", "three", "four"])
  })
})
