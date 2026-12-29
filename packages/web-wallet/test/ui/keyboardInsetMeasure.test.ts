// @vitest-environment node
/** Where the keyboard overlays the page, the visual viewport measures it, once it settles. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  keyboardInset,
  revealAboveKeyboard,
  revealFocusedField,
} from "../../src/ui/parts/keyboardInset"
import { viewportSettled } from "../../src/ui/parts/viewportSettled"

/** iOS Safari's visual viewport: the page keeps its height while the keyboard covers part of it. */
class FakeViewport extends EventTarget {
  height = 800
  offsetTop = 0
}

let viewport: FakeViewport
let scrollBy: ReturnType<typeof vi.fn>
const box = (bottom: number) => ({ getBoundingClientRect: () => ({ bottom }) })
const resize = (height: number) => {
  viewport.height = height
  viewport.dispatchEvent(new Event("resize"))
}

beforeEach(() => {
  vi.useFakeTimers()
  viewport = new FakeViewport()
  scrollBy = vi.fn()
  vi.stubGlobal("window", { visualViewport: viewport, innerHeight: 800, scrollBy })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("keyboardInset", () => {
  it("is how far the keyboard covers a box, and the visible height", () => {
    viewport.height = 500
    viewport.offsetTop = 20
    expect(keyboardInset(window)).toEqual({ inset: 280, visible: 500 })
    expect(keyboardInset(window, 400)).toEqual({ inset: 0, visible: 500 })
  })

  it("is undefined without a visual viewport", () => {
    expect(keyboardInset({} as Window)).toBeUndefined()
  })
})

describe("viewportSettled", () => {
  it("settles once the viewport stops resizing, and at most after the limit", async () => {
    let settled = false
    void viewportSettled(120, 600).then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(100)
    resize(700)
    await vi.advanceTimersByTimeAsync(100)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(20)
    expect(settled).toBe(true)

    settled = false
    void viewportSettled(120, 600).then(() => (settled = true))
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(100)
      resize(600 + i)
    }
    expect(settled).toBe(true)
  })

  it("settles at once without a visual viewport", async () => {
    vi.stubGlobal("window", {})
    await viewportSettled()
  })
})

describe("revealAboveKeyboard", () => {
  it("scrolls the page by what the keyboard covers, once it settles", async () => {
    const form = { ...box(700), isConnected: true } as unknown as HTMLElement
    const revealed = revealAboveKeyboard(form)
    resize(500)
    await vi.advanceTimersByTimeAsync(120)
    await revealed
    expect(scrollBy).toHaveBeenCalledWith({ top: 200 })
  })

  it("scrolls nothing for a box above the keyboard, or one that left the page", async () => {
    viewport.height = 500
    await Promise.all([
      revealAboveKeyboard({ ...box(480), isConnected: true } as unknown as HTMLElement),
      revealAboveKeyboard({ ...box(700), isConnected: false } as unknown as HTMLElement),
      vi.advanceTimersByTimeAsync(600),
    ])
    expect(scrollBy).not.toHaveBeenCalled()
  })
})

describe("revealFocusedField", () => {
  /** A field at `top`..`top + 50` in a sheet that scrolls, shown from 0 to 800 on the page. */
  function sheet(top: number, { focused = true, scrollTop = 0 } = {}) {
    const dialog = {}
    const scroller = {
      parentElement: dialog,
      scrollTop,
      scrollHeight: 1000,
      clientHeight: 800,
      getBoundingClientRect: () => ({ top: 0, bottom: 800 }),
    }
    const field = {
      parentElement: scroller,
      closest: () => dialog,
      getBoundingClientRect: () => ({ top, bottom: top + 50 }),
    }
    vi.stubGlobal("document", { activeElement: focused ? field : undefined })
    vi.stubGlobal("getComputedStyle", (el: unknown) => ({
      overflowY: el === scroller ? "auto" : "visible",
    }))
    return { field: field as unknown as HTMLElement, scroller }
  }

  it("centers a field the keyboard covers in what still shows of the sheet, once it settles", async () => {
    const { field, scroller } = sheet(560)
    const revealed = revealFocusedField(field)
    resize(500)
    await vi.advanceTimersByTimeAsync(120)
    await revealed
    expect(scroller.scrollTop).toBe(335)
  })

  it("moves a field that ends just above the keyboard clear of the bars iOS lays over it", async () => {
    const { field, scroller } = sheet(420)
    const revealed = revealFocusedField(field)
    resize(500)
    await vi.advanceTimersByTimeAsync(120)
    await revealed
    expect(scroller.scrollTop).toBe(195)
  })

  it("scrolls the sheet back to a field above what iOS's panned viewport shows", async () => {
    viewport.height = 500
    viewport.offsetTop = 300
    const { field, scroller } = sheet(100, { scrollTop: 600 })
    await Promise.all([revealFocusedField(field), vi.advanceTimersByTimeAsync(600)])
    expect(scroller.scrollTop).toBe(175)
  })

  it("leaves a field alone where it shows, or once it lost focus", async () => {
    const shown = sheet(300)
    await Promise.all([revealFocusedField(shown.field), vi.advanceTimersByTimeAsync(600)])
    expect(shown.scroller.scrollTop).toBe(0)
    viewport.height = 500
    const blurred = sheet(560, { focused: false })
    await Promise.all([revealFocusedField(blurred.field), vi.advanceTimersByTimeAsync(600)])
    expect(blurred.scroller.scrollTop).toBe(0)
  })
})
