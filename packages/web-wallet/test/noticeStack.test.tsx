import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NoticeStack } from "../src/ui/NoticeStack"

/** jsdom has no ResizeObserver: a fake that hands the test the callback and the observed element. */
class FakeResizeObserver {
  static latest: FakeResizeObserver | undefined
  observed: Element | undefined
  disconnected = false
  constructor(readonly callback: () => void) {
    FakeResizeObserver.latest = this
  }
  observe(target: Element) {
    this.observed = target
  }
  disconnect() {
    this.disconnected = true
  }
}

describe("NoticeStack", () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    document.documentElement.style.removeProperty("--ww-notice-height")
  })

  it("publishes the stack's measured height and clears it on unmount", () => {
    act(() => root.render(<NoticeStack>{<div>strip</div>}</NoticeStack>))
    const observer = FakeResizeObserver.latest!
    const stack = container.querySelector(".ww-notice-stack") as HTMLDivElement
    expect(observer.observed).toBe(stack)
    Object.defineProperty(stack, "offsetHeight", { value: 48, configurable: true })
    act(() => observer.callback())
    expect(document.documentElement.style.getPropertyValue("--ww-notice-height")).toBe("48px")
    act(() => root.unmount())
    expect(observer.disconnected).toBe(true)
    expect(document.documentElement.style.getPropertyValue("--ww-notice-height")).toBe("")
    root = createRoot(container)
  })
})
