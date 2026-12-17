import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { mountStart } from "../src/home/start"
import {
  accountAvailability,
  normalizeTag,
  tagSuggestions,
  validTag,
  type TagAvailability,
} from "../src/home/tagAvailability"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillCopy(readFileSync(join(root, "index.html"), "utf-8"))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(check: TagAvailability["check"]) {
  const { window } = new JSDOM(html)
  vi.stubGlobal("window", window)
  vi.stubGlobal("document", window.document)
  const section = window.document.querySelector<HTMLElement>("#start")!
  mountStart(section, false, { check })
  const input = section.querySelector<HTMLInputElement>("[data-tag-input]")!
  return {
    section,
    input,
    status: () => section.querySelector<HTMLElement>("[data-tag-status]")!,
    cta: () => section.querySelector<HTMLAnchorElement>("[data-tag-continue]")!,
    payPage: () => section.querySelector<HTMLElement>("[data-pay-page]")!,
    suggestions: () =>
      Array.from(
        section.querySelectorAll<HTMLButtonElement>(".start__suggestion"),
        (button) => button.textContent,
      ),
    type: (value: string) => {
      input.value = value
      input.dispatchEvent(new window.Event("input", { bubbles: true }))
      vi.advanceTimersByTime(350)
    },
  }
}

describe("tag rules", () => {
  it("uses the wallet's normalizer and accepts 1 to 31 characters", () => {
    expect(normalizeTag(" @Alice.zk.money ")).toBe("alice")
    expect(normalizeTag("a")).toBe("a")
    expect(normalizeTag("a".repeat(31))).toBe("a".repeat(31))
    expect(normalizeTag("a".repeat(32))).toBeNull()
    expect(validTag("private-otter")).toBe(true)
    expect(validTag("bob_smith")).toBe(false)
    expect(validTag("xn--foo")).toBe(false)
    expect(validTag("-alice")).toBe(false)
    expect(validTag("alice-")).toBe(false)
  })

  it("maps the real response contract and hashes without sending the tag", async () => {
    const requests: string[] = []
    const fetch = vi.fn(async (url: string) => {
      requests.push(url)
      return new Response(JSON.stringify({ status: "blocked", blocked: true }))
    })
    vi.stubGlobal("fetch", fetch)
    const client = accountAvailability("zk.money")
    await expect(client.check("maria")).resolves.toBe("taken")
    expect(requests[0]).toMatch(/^https:\/\/account\.zk\.money\/domain\/available\?nameHash=0x[0-9a-f]{64}$/)
    expect(requests[0]).not.toContain("maria")
  })

  it("uses staging and its own domain outside the apex", async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ status: "available" })))
    vi.stubGlobal("fetch", fetch)
    await accountAvailability("staging.zk.money").check("maria")
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(
      /^https:\/\/account\.staging\.zk\.money\/domain\/available\?nameHash=/,
    )
  })

  it.each([400, 403, 429, 503])("treats HTTP %i as unknown", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status })))
    await expect(accountAvailability("zk.money").check("alice")).resolves.toBe("unavailable")
  })

  it("treats a timeout or malformed answer as unknown", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("timed out", "TimeoutError")
      }),
    )
    await expect(accountAvailability("zk.money").check("alice")).resolves.toBe("unavailable")
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "odd" }))))
    await expect(accountAvailability("zk.money").check("alice")).resolves.toBe("unavailable")
  })
})

describe("tag picker", () => {
  it("shows the latest available answer, pay page and wallet handoff", async () => {
    const page = mount(async () => "available")
    page.type("alice")
    await vi.runAllTimersAsync()
    expect(page.status().textContent).toBe("That tag is available.")
    expect(page.payPage().textContent).toBe("Your pay page: zk.money/pay/alice")
    expect(page.cta().href).toBe("https://wallet.zk.money/?flow=tag&tag=alice")
  })

  it("turns reserved names into taken and live suggestions", async () => {
    const checked: string[] = []
    const page = mount(async (tag) => {
      checked.push(tag)
      return tag === "maria" ? "taken" : "available"
    })
    page.type("maria")
    await vi.runAllTimersAsync()
    expect(page.status().textContent).toBe("That tag is taken. Try another.")
    expect(page.suggestions()).toEqual(["@maria-1", "@maria-2", "@mariapay"])
    expect(checked).toEqual(["maria", "maria-1", "maria-2", "mariapay"])
    expect(page.cta().getAttribute("aria-disabled")).toBe("true")
  })

  it("ignores stale answers when the input changes", async () => {
    let resolveFirst!: (status: "taken" | "available") => void
    const page = mount(
      (tag) =>
        tag === "alice"
          ? new Promise((resolve) => {
              resolveFirst = resolve
            })
          : Promise.resolve("available"),
    )
    page.type("alice")
    page.type("bob")
    await vi.runAllTimersAsync()
    resolveFirst("taken")
    await vi.runAllTimersAsync()
    expect(page.status().dataset.state).toBe("available")
    expect(page.payPage().textContent).toContain("/bob")
  })

  it("keeps Continue usable on unknown so the wallet can decide", async () => {
    const page = mount(async () => "unavailable")
    page.type("alice")
    await vi.runAllTimersAsync()
    expect(page.status().textContent).toBe("Check availability in the wallet")
    expect(page.cta().getAttribute("aria-disabled")).toBe("false")
    expect(page.cta().href).toBe("https://wallet.zk.money/?flow=tag&tag=alice")
    const past = page.section.querySelector<HTMLAnchorElement>("[data-past-tag]")!
    expect(past.href).toBe("https://wallet.zk.money/?welcome-back")
    expect(past.textContent).toBe("Your tag is free.")
  })

  it("rejects invalid names before calling the service", async () => {
    const check = vi.fn(async () => "available" as const)
    const page = mount(check)
    page.type("bob_smith")
    await vi.runAllTimersAsync()
    expect(check).not.toHaveBeenCalled()
    expect(page.status().textContent).toContain("Use 1 to 31")
    expect(page.cta().getAttribute("aria-disabled")).toBe("true")
  })

  it("caps live suggestion checks at three", async () => {
    const check = vi.fn(async () => "available" as const)
    await tagSuggestions("maria", { check })
    expect(check).toHaveBeenCalledTimes(3)
  })
})