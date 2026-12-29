import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { mountReceive } from "../src/home/receive/receive"
import { mountSend } from "../src/home/send/send"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillCopy(readFileSync(join(root, "index.html"), "utf-8"))

class Observer {
  static current: Observer
  target?: Element
  constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {
    Observer.current = this
  }
  observe(target: Element) {
    this.target = target
  }
  disconnect() {}
  fire(on: boolean) {
    this.callback([{ isIntersecting: on }])
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(id: "send" | "receive", reduceMotion = false) {
  const { window } = new JSDOM(html, { pretendToBeVisual: true })
  vi.stubGlobal("window", window)
  vi.stubGlobal("document", window.document)
  vi.stubGlobal("HTMLElement", window.HTMLElement)
  vi.stubGlobal("requestAnimationFrame", () => 0)
  vi.stubGlobal("cancelAnimationFrame", () => {})
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  )
  vi.stubGlobal("IntersectionObserver", Observer)
  Object.assign(window, {
    IntersectionObserver: Observer,
    requestAnimationFrame: () => 0,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  })
  Object.assign(window.SVGElement.prototype, {
    getTotalLength: () => 100,
    getPointAtLength: () => ({ x: 0, y: 0 }),
  })
  const section = window.document.getElementById(id)!
  if (id === "send") mountSend(section, reduceMotion)
  else mountReceive(section, reduceMotion)
  const tab = (index: number) =>
    section.querySelectorAll<HTMLElement>(`[data-${id}-${id === "send" ? "step" : "use"}]`)[index]
  const selected = () =>
    Array.from(
      section.querySelectorAll<HTMLElement>(`[data-${id}-${id === "send" ? "step" : "use"}]`),
    ).findIndex((el) => el.getAttribute("aria-selected") === "true")
  return { section, tab, selected, observed: () => Observer.current.target }
}

describe("Send and Receive autoplay", () => {
  it.each([
    ["send", "[data-send-card]"],
    ["receive", "[data-receive-scene]"],
  ] as const)("observes the stage that contains the %s scene", (id, sceneSelector) => {
    const page = mount(id)
    const scene = page.section.querySelector(sceneSelector)!
    expect(page.observed()).toBe(scene.parentElement)
    expect(page.observed()?.contains(scene)).toBe(true)
  })

  it.each(["send", "receive"] as const)("advances and loops the %s tabs", (id) => {
    const page = mount(id)
    Observer.current.fire(true)
    const lengths = id === "send" ? [4400, 4000, 5400] : [6800, 7200, 6800]
    expect(page.selected()).toBe(0)
    for (const [index, length] of lengths.entries()) {
      vi.advanceTimersByTime(length)
      expect(page.selected()).toBe((index + 1) % 3)
    }
  })

  it("keeps every Send card complete under reduced motion", () => {
    const page = mount("send", true)
    Observer.current.fire(true)
    expect(page.section.querySelector("[data-send-amount]")?.textContent).toBe("$50.00")
    expect(page.section.querySelector("[data-send-note]")?.textContent).toBe(
      "For the concert tickets",
    )
    expect(page.section.querySelector("[data-send-pill]")?.classList.contains("is-in")).toBe(true)

    page.tab(1).querySelector("h3")!.click()
    for (const selector of [
      "[data-send-message]",
      "[data-send-link-message]",
      "[data-send-reply]",
    ]) {
      expect(page.section.querySelector(selector)?.classList.contains("is-in")).toBe(true)
    }

    page.tab(2).querySelector("h3")!.click()
    expect(page.section.querySelector("[data-send-receive]")?.classList.contains("is-done")).toBe(
      true,
    )
  })

  it("marks a picked Send step as done and stops autoplay", () => {
    const page = mount("send")
    Observer.current.fire(true)
    page.tab(2).querySelector("h3")!.click()
    vi.advanceTimersByTime(15000)
    expect(page.selected()).toBe(2)
    expect(page.tab(0).classList.contains("is-done")).toBe(true)
    expect(page.tab(1).classList.contains("is-done")).toBe(true)
  })
})
