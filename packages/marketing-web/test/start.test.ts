import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { mountStart } from "../src/home/start/start"
import { ping } from "../src/metrics"

vi.mock("../src/metrics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/metrics")>()
  return { ...actual, ping: vi.fn() }
})
import {
  accountAvailability,
  normalizeTag,
  tagSuggestions,
  validTag,
  type TagAvailability,
} from "../src/home/start/tagAvailability"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillCopy(readFileSync(join(root, "index.html"), "utf-8"))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function mount(check: TagAvailability["check"], url?: string) {
  const { window } = new JSDOM(html, { url })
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
    form: () => section.querySelector<HTMLFormElement>("[data-tag-form]")!,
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
    submit: () => {
      const event = new window.Event("submit", { bubbles: true, cancelable: true })
      section.querySelector<HTMLFormElement>("[data-tag-form]")!.dispatchEvent(event)
      return event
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
    expect(requests[0]).toMatch(
      /^https:\/\/account\.zk\.money\/domain\/available\?nameHash=0x[0-9a-f]{64}$/,
    )
    expect(requests[0]).not.toContain("maria")
  })

  it("uses staging and its own domain outside the apex", async () => {
    const fetch = vi.fn(
      async (_url: string) => new Response(JSON.stringify({ status: "available" })),
    )
    vi.stubGlobal("fetch", fetch)
    await accountAvailability("staging.zk.money").check("maria")
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(
      /^https:\/\/account\.staging\.zk\.money\/domain\/available\?nameHash=/,
    )
  })

  it.each([400, 403, 429, 503])("treats HTTP %i as unknown", async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status })),
    )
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ status: "odd" }))),
    )
    await expect(accountAvailability("zk.money").check("alice")).resolves.toBe("unavailable")
  })
})

describe("tag picker", () => {
  it("matches the tags heading's struck 0xAddress treatment", () => {
    const { window } = new JSDOM(html)
    const heading = window.document.querySelector(".tags__title s")!
    const lede = window.document.querySelector(".start__lede s")!
    expect(heading.textContent).toBe("0xAddress")
    expect(lede.textContent).toBe("0xAddress")
    expect(lede.tagName).toBe("S")
    expect(lede.classList.contains("tags__strike")).toBe(true)
  })

  it("shows the latest available answer and wallet handoff without a pay-page line", async () => {
    const page = mount(async () => "available")
    page.type("alice")
    await vi.runAllTimersAsync()
    expect(page.status().textContent).toBe("That tag is available.")
    expect(page.section.querySelector("[data-pay-page]")).toBeNull()
    expect(page.cta().textContent?.trim()).toBe("Claim tag")
    expect(page.cta().hasAttribute("aria-disabled")).toBe(false)
    expect(page.cta().tabIndex).toBe(0)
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
    expect(page.cta().hasAttribute("aria-disabled")).toBe(false)
    expect(page.cta().tabIndex).toBe(0)
  })

  it("ignores stale answers when the input changes", async () => {
    let resolveFirst!: (status: "taken" | "available") => void
    const page = mount((tag) =>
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
  })

  it("keeps Claim tag usable on unknown so the wallet can decide", async () => {
    const page = mount(async () => "unavailable")
    page.type("alice")
    await vi.runAllTimersAsync()
    expect(page.status().textContent).toBe("Check availability in the wallet")
    expect(page.cta().hasAttribute("aria-disabled")).toBe(false)
    expect(page.cta().href).toBe("https://wallet.zk.money/?flow=tag&tag=alice")
    const past = page.section.querySelector<HTMLAnchorElement>("[data-past-tag]")!
    expect(past.href).toBe("https://wallet.zk.money/?welcome-back")
    expect(past.textContent).toBe("Your tag is free.")
  })

  it("sends the tag and the past-user link to the staging wallet from staging", async () => {
    const page = mount(async () => "available", "https://staging.zk.money/")
    page.type("alice")
    await vi.runAllTimersAsync()
    expect(page.cta().href).toBe("https://wallet.staging.zk.money/?flow=tag&tag=alice")
    const past = page.section.querySelector<HTMLAnchorElement>("[data-past-tag]")!
    expect(past.href).toBe("https://wallet.staging.zk.money/?welcome-back")
  })

  it("hides the helper until an invalid tag is typed or submitted", async () => {
    const check = vi.fn(async () => "available" as const)
    const page = mount(check)
    expect(page.status().textContent).toBe("")
    page.type("bob_smith")
    await vi.runAllTimersAsync()
    expect(check).not.toHaveBeenCalled()
    expect(page.status().textContent).toBe("")
    const event = page.submit()
    expect(event.defaultPrevented).toBe(true)
    expect(page.status().textContent).toContain("Use 1 to 31")
    expect(page.status().dataset.state).toBe("error")
    expect(page.input.getAttribute("aria-invalid")).toBe("true")
    expect(page.section.ownerDocument.activeElement).toBe(page.input)
    expect(page.cta().hasAttribute("aria-disabled")).toBe(false)
  })

  it("asks for a tag on empty submit and keeps focus in the input", () => {
    const page = mount(async () => "available")
    const event = page.submit()
    expect(event.defaultPrevented).toBe(true)
    expect(page.status().textContent).toBe("Enter your tag.")
    expect(page.status().dataset.state).toBe("error")
    expect(page.section.ownerDocument.activeElement).toBe(page.input)
  })

  it("keeps suggestions after a taken submit and focuses the input", async () => {
    const page = mount(async (tag) => (tag === "maria" ? "taken" : "available"))
    page.type("maria")
    await vi.runAllTimersAsync()
    page.submit()
    expect(page.status().textContent).toBe("That tag is taken. Try another.")
    expect(page.status().dataset.state).toBe("error")
    expect(page.suggestions()).toEqual(["@maria-1", "@maria-2", "@mariapay"])
    expect(page.section.ownerDocument.activeElement).toBe(page.input)
  })

  it("caps live suggestion checks at three", async () => {
    const check = vi.fn(async () => "available" as const)
    await tagSuggestions("maria", { check })
    expect(check).toHaveBeenCalledTimes(3)
  })

  it("sends one settled check and the tag-aware claim without the tag", async () => {
    const page = mount(async () => "available")
    page.type("alice")
    await vi.runAllTimersAsync()
    page.type("alice")
    await vi.runAllTimersAsync()
    expect(ping).toHaveBeenCalledTimes(1)
    expect(ping).toHaveBeenCalledWith("marketing_tag_checked", { tag_result: "available" })

    page.cta().dispatchEvent(
      new page.section.ownerDocument.defaultView!.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(ping).toHaveBeenCalledWith("marketing_tag_claim_clicked", { tag_result: "available" })
    expect(JSON.stringify(vi.mocked(ping).mock.calls)).not.toContain("alice")
  })

  it("reports unknown and invalid checks only after the typing pause", async () => {
    const unknown = mount(async () => "unavailable")
    unknown.type("alice")
    expect(ping).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(ping).toHaveBeenCalledWith("marketing_tag_checked", { tag_result: "unknown" })

    vi.mocked(ping).mockClear()
    const invalid = mount(async () => "available")
    invalid.input.value = "not_valid"
    invalid.input.dispatchEvent(new window.Event("input", { bubbles: true }))
    expect(ping).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(350)
    expect(ping).toHaveBeenCalledWith("marketing_tag_checked", { tag_result: "invalid" })
  })

  it("sends the suggestion position and no suggested tag", async () => {
    const page = mount(async (tag) => (tag === "maria" ? "taken" : "available"))
    page.type("maria")
    await vi.runAllTimersAsync()
    vi.mocked(ping).mockClear()
    const second = page.section.querySelectorAll<HTMLButtonElement>(".start__suggestion")[1]!
    second.click()
    expect(ping).toHaveBeenCalledWith("marketing_tag_suggestion_tapped", { position: "2" })
    expect(JSON.stringify(vi.mocked(ping).mock.calls)).not.toContain("maria-2")
  })
})
