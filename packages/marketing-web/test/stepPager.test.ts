import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { mountStepPager } from "../src/home/shared/stepPager"

afterEach(() => vi.unstubAllGlobals())

function mount(scrollWidth: number) {
  const { window } = new JSDOM(`<ol aria-label="Steps"><li></li><li></li><li></li></ol>`)
  vi.stubGlobal("document", window.document)
  vi.stubGlobal("window", window)
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0))
  const list = window.document.querySelector("ol")!
  const steps = Array.from(list.querySelectorAll("li"))
  steps.forEach((step, i) => {
    Object.defineProperty(step, "offsetLeft", { value: 20 + i * 188 })
    Object.defineProperty(step, "offsetWidth", { value: 176 })
  })
  Object.defineProperty(list, "scrollWidth", { value: scrollWidth })
  Object.defineProperty(list, "clientWidth", { value: 350 })
  Object.defineProperty(list, "scrollLeft", { value: 0, writable: true })
  const scrollTo = vi.fn()
  Object.assign(list, { scrollTo })
  mountStepPager(list, steps, false)
  const pager = list.nextElementSibling as HTMLElement
  const dots = Array.from(pager.querySelectorAll("button"))
  return { window, list, steps, pager, dots, scrollTo }
}

const lit = (dots: HTMLElement[]) => dots.map((dot) => dot.getAttribute("aria-current") === "step")

describe("the step pager", () => {
  it("labels each dot by step and lights the one at the scroll position", () => {
    const { window, list, pager, dots } = mount(572)
    expect(pager.getAttribute("aria-label")).toBe("Steps")
    expect(dots.map((dot) => dot.getAttribute("aria-label"))).toEqual([
      "Step 1 of 3",
      "Step 2 of 3",
      "Step 3 of 3",
    ])
    expect(lit(dots)).toEqual([true, false, false])
    for (const [left, expected] of [
      [188, [false, true, false]],
      [222, [false, false, true]],
    ] as const) {
      list.scrollLeft = left
      list.dispatchEvent(new window.Event("scroll"))
      expect(lit(dots)).toEqual(expected)
    }
  })

  it("opens a step and scrolls to it when its dot is tapped", () => {
    const { steps, dots, scrollTo } = mount(572)
    const click = vi.fn()
    steps[1].addEventListener("click", click)
    dots[1].click()
    expect(click).toHaveBeenCalledOnce()
    expect(scrollTo).toHaveBeenCalledWith({ left: 188, behavior: "smooth" })
    dots[2].click()
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 222, behavior: "smooth" })
  })

  it("hides while every step fits in the row", () => {
    expect(mount(350).pager.hidden).toBe(true)
    expect(mount(572).pager.hidden).toBe(false)
  })
})
