import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mountOxide } from "../src/home/oxide/oxide"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = readFileSync(join(root, "index.html"), "utf-8")

/** The ring's visual contract: nothing at rest, purple dashed while checking, green/red after. */
const STATE = {
  idle: { opacity: "0", stroke: "" },
  wait: { opacity: "1", stroke: "url(#oxide-accent)", dash: "6 10" },
  pass: { opacity: "1", stroke: "var(--oxide-pass)" },
  fail: { opacity: "1", stroke: "var(--oxide-fail)" },
} as const

describe("Oxide vault lock states", () => {
  let enter!: () => void
  beforeEach(() => {
    vi.useFakeTimers()
    const observer = class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        enter = () => this.callback([{ isIntersecting: true }])
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("window", { setTimeout, clearTimeout, IntersectionObserver: observer })
    vi.stubGlobal("IntersectionObserver", observer)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function mount() {
    const { window } = new JSDOM(html)
    const document = window.document
    vi.stubGlobal("document", document)
    mountOxide(document.body, false)
    enter()
    const root = document.body
    const ring = (name: string) => root.querySelector<SVGElement>(`[data-ring="${name}"]`)!
    const lock = (name: string) => root.querySelector<HTMLElement>(`[data-lock="${name}"]`)!
    const label = (name: string) => lock(name).querySelector("[data-status]")?.textContent
    return { document, window, ring, lock, label }
  }

  it("starts both rings neutral while the labels wait", () => {
    const page = mount()
    for (const name of ["aztec", "oxide"]) {
      expect(page.ring(name).getAttribute("data-state")).toBe("idle")
      expect(page.lock(name).getAttribute("data-state")).toBe("idle")
      expect(page.label(name)).toBe("Waiting")
    }
  })

  it("shows only the active lock as purple dashed while checking", async () => {
    const page = mount()
    await vi.advanceTimersByTimeAsync(1400)
    expect(page.ring("aztec").getAttribute("data-state")).toBe("wait")
    expect(page.ring("oxide").getAttribute("data-state")).toBe("idle")
    expect(page.ring("oxide").getAttribute("data-state")).toBe("idle")
    expect(page.label("aztec")).toBe("Checking")
    expect(page.label("oxide")).toBe("Waiting")
  })

  it("turns a lock green only after it passes, in the real sequence", async () => {
    const page = mount()
    await vi.advanceTimersByTimeAsync(2400)
    expect(page.ring("aztec").getAttribute("data-state")).toBe("pass")
    expect(page.ring("oxide").getAttribute("data-state")).toBe("idle")
    await vi.advanceTimersByTimeAsync(1300)
    expect(page.ring("oxide").getAttribute("data-state")).toBe("wait")
    await vi.advanceTimersByTimeAsync(1100)
    expect(page.ring("oxide").getAttribute("data-state")).toBe("pass")
    expect(page.label("oxide")).toBe("Unlocked")
  })

  it("keeps one loop when the observer fires again mid-run", async () => {
    const page = mount()
    await vi.advanceTimersByTimeAsync(2000)
    enter()
    await vi.advanceTimersByTimeAsync(2700)
    expect(page.ring("oxide").getAttribute("data-state")).toBe("pass")
  })

  it("plays a dial's own check when it is tapped", async () => {
    const page = mount()
    page.document.querySelector<HTMLButtonElement>('[data-mode="forged"]')!.click()
    await vi.advanceTimersByTimeAsync(4700)
    page.ring("oxide").dispatchEvent(new page.window.Event("click"))
    expect(page.ring("oxide").getAttribute("data-state")).toBe("wait")
    expect(page.ring("aztec").getAttribute("data-state")).toBe("pass")
    await vi.advanceTimersByTimeAsync(1100)
    expect(page.ring("oxide").getAttribute("data-state")).toBe("fail")
  })

  it("opens the door once both dials pass", async () => {
    const page = mount()
    function animate(this: HTMLElement, frames: Keyframe[]) {
      return {
        finished: Promise.resolve(),
        commitStyles: () => Object.assign(this.style, frames.at(-1)),
        cancel() {},
      }
    }
    Object.assign(page.window.HTMLElement.prototype, { animate })
    const door = page.document.querySelector<HTMLElement>("[data-door]")!
    page.ring("aztec").dispatchEvent(new page.window.Event("click"))
    await vi.advanceTimersByTimeAsync(1100)
    page.ring("oxide").dispatchEvent(new page.window.Event("click"))
    await vi.advanceTimersByTimeAsync(1400)
    expect(page.ring("oxide").getAttribute("data-state")).toBe("pass")
    expect(door.style.transform).toBe("rotateY(-9deg)")
  })

  it("leaves Oxide red and the door shut on a forged proof", async () => {
    const page = mount()
    page.document.querySelector<HTMLButtonElement>('[data-mode="forged"]')!.click()
    await vi.advanceTimersByTimeAsync(4700)
    expect(page.ring("aztec").getAttribute("data-state")).toBe("pass")
    expect(page.ring("oxide").getAttribute("data-state")).toBe("fail")
    expect(page.label("oxide")).toBe("Stays locked")
    expect(page.document.querySelector<HTMLElement>("[data-door]")!.style.transform).toBe(
      "rotateY(0deg)",
    )
  })
})

describe("Oxide ring styles", () => {
  it("keeps green off every non-pass state", () => {
    const css = readFileSync(join(root, "src/home/oxide/oxide.css"), "utf-8")
    expect(css).toMatch(/\.oxide__ring \{[^}]*opacity: 0/)
    expect(css).toMatch(/\.oxide__ring\[data-state="pass"\] \{[^}]*opacity: 1/)
    expect(css).toMatch(/\.oxide__ring\[data-state="wait"\] \{[^}]*stroke: url\(#oxide-accent\)/)
    expect(css).toMatch(/\.oxide__ring\[data-state="fail"\] \{[^}]*stroke: var\(--oxide-fail\)/)
    expect(css).toMatch(/^\.oxide__lock-status \{[^}]*color: var\(--oxide-wait\)/m)
    expect(css).toMatch(
      /^\.oxide__lock\[data-state="pass"\] \.oxide__lock-status \{[^}]*color: var\(--oxide-pass\)/m,
    )
    expect(css).not.toMatch(/^\.oxide__lock-status \{[^}]*color: var\(--oxide-pass\)/m)
    expect(STATE.idle.opacity).toBe("0")
    expect(STATE.wait.stroke).toBe("url(#oxide-accent)")
    expect(STATE.pass.stroke).toBe("var(--oxide-pass)")
    expect(STATE.fail.stroke).toBe("var(--oxide-fail)")
  })
})
