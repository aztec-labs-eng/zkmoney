/**
 * The tab's visibility follows the tab while something subscribes, and reads the tab while nothing
 * does.
 */
import { describe, expect, it } from "vitest"
import { documentVisibility } from "../../src/platform/browserPlatform"

const show = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state })
  document.dispatchEvent(new Event("visibilitychange"))
}

describe("documentVisibility", () => {
  it("tells its subscribers each change, and reads the tab while nothing subscribes", () => {
    const visible = documentVisibility()
    show("hidden")
    expect(visible.get()).toBe(false)
    const told: boolean[] = []
    const stop = visible.subscribe(() => told.push(visible.get()))
    expect(visible.get()).toBe(false)
    show("visible")
    stop()
    expect(told.at(-1)).toBe(true)

    show("hidden")
    expect(visible.get()).toBe(false)
    show("visible")
  })
})
