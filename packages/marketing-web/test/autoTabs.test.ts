import { JSDOM } from "jsdom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mountAutoTabs } from "../src/home/shared/autoTabs"

function setup() {
  const dom = new JSDOM(
    `<section id="demo">
      <ol data-list>
        <li data-tab class="is-on"><h3>One</h3><p>First</p></li>
        <li data-tab><h3>Two</h3><p>Second</p></li>
        <li data-tab><h3>Three</h3><p>Third</p></li>
      </ol>
      <div data-stage>
        <div data-panel id="one" class="is-on"></div>
        <div data-panel id="two"></div>
        <div data-panel id="three"></div>
      </div>
    </section>`,
    { pretendToBeVisual: true },
  )
  const { window } = dom
  const root = window.document.querySelector<HTMLElement>("#demo")!
  const list = root.querySelector<HTMLElement>("[data-list]")!
  const stage = root.querySelector<HTMLElement>("[data-stage]")!
  const tabs = Array.from(root.querySelectorAll<HTMLElement>("[data-tab]"))
  const panels = Array.from(root.querySelectorAll<HTMLElement>("[data-panel]"))
  const selected = () => tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true")
  return { window, root, list, stage, tabs, panels, selected }
}

type Setup = ReturnType<typeof setup>

let page: Setup
let observer: Observer

class Observer {
  constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {
    observer = this
  }
  observe() {}
  disconnect() {}
  fire(on: boolean) {
    this.callback([{ isIntersecting: on }])
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  page = setup()
  vi.stubGlobal("window", page.window)
  vi.stubGlobal("document", page.window.document)
  vi.stubGlobal("HTMLElement", page.window.HTMLElement)
  vi.stubGlobal("IntersectionObserver", Observer)
  Object.assign(page.window, {
    IntersectionObserver: Observer,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  })
  mountAutoTabs({
    root: page.root,
    list: page.list,
    tabs: page.tabs,
    panels: page.panels,
    stage: page.stage,
    lengths: [1000, 2000, 3000],
    tabSelector: "[data-tab]",
    reduceMotion: false,
    show(index) {
      page.panels.forEach((panel, k) => panel.classList.toggle("is-on", k === index))
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const movePointer = () => {
  const move = new page.window.MouseEvent("pointermove", {
    clientX: 100,
    clientY: 100,
    bubbles: true,
  })
  Object.defineProperty(move, "pointerType", { value: "mouse" })
  page.root.dispatchEvent(move)
}

describe("mountAutoTabs", () => {
  it("plays every tab in turn and loops from the first", () => {
    observer.fire(true)
    expect(page.selected()).toBe(0)
    expect(page.tabs[0].classList.contains("is-auto")).toBe(true)

    vi.advanceTimersByTime(1000)
    expect(page.selected()).toBe(1)
    vi.advanceTimersByTime(2000)
    expect(page.selected()).toBe(2)
    vi.advanceTimersByTime(3000)
    expect(page.selected()).toBe(0)
    expect(page.tabs[0].classList.contains("is-auto")).toBe(true)
  })

  it("pauses while the pointer is over it, resumes on leave, and restarts after leaving the page", () => {
    observer.fire(true)
    vi.advanceTimersByTime(1000)
    expect(page.selected()).toBe(1)

    movePointer()
    expect(page.root.classList.contains("is-paused")).toBe(true)
    vi.advanceTimersByTime(2500)
    expect(page.selected()).toBe(1)

    page.root.dispatchEvent(new page.window.MouseEvent("pointerleave", { bubbles: true }))
    expect(page.root.classList.contains("is-paused")).toBe(false)
    vi.advanceTimersByTime(1999)
    expect(page.selected()).toBe(1)
    vi.advanceTimersByTime(1)
    expect(page.selected()).toBe(2)

    observer.fire(false)
    observer.fire(true)
    expect(page.selected()).toBe(0)
  })

  it("keeps autoplay moving after leaving and returning", () => {
    observer.fire(true)
    vi.advanceTimersByTime(1000)
    expect(page.selected()).toBe(1)
    observer.fire(false)
    observer.fire(true)
    expect(page.selected()).toBe(0)

    vi.advanceTimersByTime(1000)
    expect(page.selected()).toBe(1)
    vi.advanceTimersByTime(2000)
    expect(page.selected()).toBe(2)
  })

  it("stops for good after a manual pick", () => {
    observer.fire(true)
    page.tabs[2].querySelector("h3")!.click()
    vi.advanceTimersByTime(10000)
    expect(page.selected()).toBe(2)
    expect(page.tabs.some((tab) => tab.classList.contains("is-auto"))).toBe(false)
  })

  it("keeps pointer rest and keyboard focus as independent holds", () => {
    observer.fire(true)
    movePointer()
    page.tabs[0].dispatchEvent(new page.window.FocusEvent("focusin", { bubbles: true }))
    page.root.dispatchEvent(new page.window.MouseEvent("pointerleave", { bubbles: true }))
    vi.advanceTimersByTime(5000)
    expect(page.selected()).toBe(0)

    page.tabs[0].dispatchEvent(
      new page.window.FocusEvent("focusout", {
        bubbles: true,
        relatedTarget: page.window.document.body,
      }),
    )
    vi.advanceTimersByTime(1000)
    expect(page.selected()).toBe(1)
  })

  it("shows the first panel without autoplay under reduced motion", () => {
    mountAutoTabs({
      root: page.root,
      list: page.list,
      tabs: page.tabs,
      panels: page.panels,
      stage: page.stage,
      lengths: [1000, 2000, 3000],
      tabSelector: "[data-tab]",
      reduceMotion: true,
      show(index) {
        page.panels.forEach((panel, k) => panel.classList.toggle("is-on", k === index))
      },
    })
    vi.advanceTimersByTime(5000)
    expect(page.selected()).toBe(0)
    expect(page.tabs.some((tab) => tab.classList.contains("is-auto"))).toBe(false)
  })
})
