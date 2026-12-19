import { describe, expect, it } from "vitest"
import { cardFlowTransition, type CardFlowState } from "../../src/card/cardFlowState"
describe("card request screen transition", () => {
  const unknown: CardFlowState = { panel: "controls", phase: "unknown", requestRef: "request-1" }
  it("preserves unresolved identity through navigation and prevents replacement requests", () => {
    expect(cardFlowTransition(unknown, { type: "open", panel: "overview" })).toEqual({
      ...unknown,
      panel: "overview",
    })
    expect(cardFlowTransition(unknown, { type: "submit", requestRef: "request-2" })).toBe(unknown)
  })
  it("ignores another request's result and preserves a confirmed outcome", () => {
    expect(
      cardFlowTransition(unknown, {
        type: "accepted",
        requestRef: "request-2",
        operation: "other",
      }),
    ).toBe(unknown)
    const complete = cardFlowTransition(unknown, {
      type: "outcome",
      requestRef: "request-1",
      phase: "completed",
    })
    expect(
      cardFlowTransition(complete, { type: "outcome", requestRef: "request-1", phase: "unknown" }),
    ).toBe(complete)
  })
})

it("restores unresolved work before it accepts another request identity", () => {
  const restored = cardFlowTransition(
    { panel: "overview", phase: "idle" },
    { type: "restore", requestRef: "original" },
  )
  expect(restored.phase).toBe("unknown")
  expect(cardFlowTransition(restored, { type: "submit", requestRef: "replacement" })).toBe(restored)
})
