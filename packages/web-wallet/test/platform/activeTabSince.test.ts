// @vitest-environment node
/** When this tab became the active one: the page's start until the gate sets it. */
import { describe, expect, it } from "vitest"
import { activeTabSince, setActiveTabSince } from "../../src/platform/activeTabSince"

describe("activeTabSince", () => {
  it("reads the page's start before the gate runs, then the gate's time", () => {
    expect(activeTabSince()).toBe(performance.timeOrigin)
    setActiveTabSince(1_234)
    expect(activeTabSince()).toBe(1_234)
  })
})
