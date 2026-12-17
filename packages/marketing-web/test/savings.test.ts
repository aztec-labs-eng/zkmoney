import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { apyPercent, balance, mountSavings } from "../src/home/savings/savings"
import { vaultYearlyRate } from "../src/home/savings/savingsRate"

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
    mountSavings(section, true, () => new Promise(() => {}))
    expect(input.readOnly).toBe(false)

    expect(section.querySelector("[data-savings-years]")).toBeNull()
    expect(section.querySelector(".savings__year")).toBeNull()
    expect(section.querySelector("[data-savings-years-text]")?.textContent).toBe("in 10 years,")
    expect(total.textContent).toBe("$12,000.00")
    expect(balance(100, 120)).toBe(12000)
    expect(balance(200, 120)).toBe(24000)
  })

  it("starts with no rate, no earnings and no stale percentage", () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const section = window.document.querySelector<HTMLElement>("#savings")!
    mountSavings(section, true, () => new Promise(() => {}))
    const rate = section.querySelector<HTMLElement>("[data-savings-rate-group]")!
    const growth = section.querySelector<HTMLElement>("[data-savings-growth]")!
    const earnKey = section.querySelector<HTMLElement>("[data-savings-earn-key]")!
    expect(rate.hidden).toBe(true)
    expect(growth.hidden).toBe(true)
    expect(earnKey.hidden).toBe(true)
    expect(section.querySelector("[data-savings-total]")?.textContent).toBe("$12,000.00")
    expect(section.textContent).not.toContain("3.8%")
    expect(section.textContent).not.toContain("$14,521")
    expect(section.textContent).not.toContain("$2,521")
  })

  it("shows the loaded rate and a live projection", async () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const section = window.document.querySelector<HTMLElement>("#savings")!
    const rate = 38n * 10n ** 15n
    mountSavings(section, true, async () => rate)
    await Promise.resolve()
    await Promise.resolve()
    expect(section.querySelector<HTMLElement>("[data-savings-rate-group]")?.hidden).toBe(false)
    expect(section.querySelector("[data-savings-rate]")?.textContent).toBe("3.8%")
    expect(section.querySelector<HTMLElement>("[data-savings-growth]")?.hidden).toBe(false)
    expect(section.querySelector<HTMLElement>("[data-savings-earn-key]")?.hidden).toBe(false)
    expect(section.querySelector("[data-savings-total]")?.textContent).toBe("$14,521.35")
    expect(section.querySelector("[data-savings-earned]")?.textContent).toBe("+$2,521.35")
  })

  it("hides the rate and earnings again when the read fails", async () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const section = window.document.querySelector<HTMLElement>("#savings")!
    mountSavings(section, true, async () => Promise.reject(new Error("offline")))
    await Promise.resolve()
    await Promise.resolve()
    expect(section.querySelector<HTMLElement>("[data-savings-rate-group]")?.hidden).toBe(true)
    expect(section.querySelector<HTMLElement>("[data-savings-growth]")?.hidden).toBe(true)
    expect(section.querySelector("[data-savings-total]")?.textContent).toBe("$12,000.00")
    expect(section.querySelector("[data-savings-earned]")?.textContent).toBe("+$0.00")
  })
})

describe("live rate math", () => {
  it("reads only a vault with a positive current and historical price", async () => {
    const calls: string[] = []
    const l1 = {
      async getBlockNumber() {
        return 100_000n
      },
      async readContract(args: { functionName: string; blockNumber?: bigint; address: string }) {
        calls.push(args.functionName)
        if (args.functionName === "decimals") return 18
        return args.blockNumber === undefined
          ? 1_100_000_000_000_000_000n
          : 1_000_000_000_000_000_000n
      },
    }
    const rate = await vaultYearlyRate(l1 as never, "0x0000000000000000000000000000000000000001")
    expect(rate).toBeGreaterThan(0n)
    expect(calls).toContain("convertToAssets")

    const none = await vaultYearlyRate(
      {
        ...l1,
        async readContract(args: { functionName: string }) {
          return args.functionName === "decimals" ? 18 : 0n
        },
      } as never,
      "0x0000000000000000000000000000000000000001",
    )
    expect(none).toBeUndefined()
  })
})
