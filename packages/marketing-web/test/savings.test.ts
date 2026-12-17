import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { balance, mountSavings } from "../src/home/savings"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillCopy(readFileSync(join(root, "index.html"), "utf-8"))

describe("savings", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("keeps a ten-year result without year controls", () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const document = window.document
    const section = document.querySelector<HTMLElement>("#savings")!
    const input = section.querySelector<HTMLInputElement>("[data-savings-monthly]")!
    const total = section.querySelector<HTMLElement>("[data-savings-total]")!
    expect(input.readOnly).toBe(true)
    mountSavings(section, true)
    expect(input.readOnly).toBe(false)

    expect(section.querySelector("[data-savings-years]")).toBeNull()
    expect(section.querySelector(".savings__year")).toBeNull()
    expect(section.querySelector("[data-savings-years-text]")?.textContent).toBe("in 10 years,")
    expect(total.textContent).toBe("$14,521.35")

    expect(balance(100, 120)).toBeCloseTo(14521.35, 2)
    expect(balance(200, 120)).toBeCloseTo(29042.71, 2)
  })
})
