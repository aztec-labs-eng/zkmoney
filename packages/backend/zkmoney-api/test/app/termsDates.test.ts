import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { TERMS_PAGES, createTermsDatesReader, termsPageDate } from "../../src/termsDates.js"

describe("the date on a terms page", () => {
  it.each([
    ["Across's terms", "<h1>Terms of Service</h1><p>Dated: October 21, 2026</p>", "2026-10-21"],
    [
      "Across's privacy policy",
      "<p>Last modified: October 22, 2025 This Privacy</p>",
      "2025-10-22",
    ],
    [
      "Sky's GitBook page, past its relative date",
      "<span>Last updated 3 months ago</span><p><strong>Last Modified:</strong>&nbsp;1 September 2026</p>",
      "2026-09-01",
    ],
    ["Morpho's terms", "<p>Version dated September 11, 2026</p>", "2026-09-11"],
    [
      "a date in a script",
      "<script>const t = 'Dated: May 1, 2020'</script><p>Dated: 2 May 2021</p>",
      "2021-05-02",
    ],
  ])("reads %s", (_page, html, date) => {
    expect(termsPageDate(html)).toBe(date)
  })

  it.each([
    ["no date line", "<p>These Terms govern your use.</p>"],
    ["only a relative date", "<p>Last updated 28 days ago</p>"],
    ["a day the month does not have", "<p>Dated: February 30, 2026</p>"],
    ["no month by that name", "<p>Dated: Smarch 3, 2026</p>"],
  ])("finds none in a page with %s", (_case, html) => {
    expect(termsPageDate(html)).toBeUndefined()
  })
})

const page = (date: string) => new Response(`<p>Dated: ${date}</p>`, { status: 200 })
const down = () => new Response("down", { status: 503 })

describe("the reader", () => {
  let clock: number
  let answers: Record<string, () => Response>
  const reader = () =>
    createTermsDatesReader({
      pages: Object.keys(answers),
      fetchImpl: async (url) => answers[String(url)](),
      now: () => clock,
      maxAgeMs: 1000,
      retryMs: 100,
    })

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    clock = 0
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("waits for its first read, keeps a page's last date through a failure, and reads again once stale", async () => {
    answers = {
      "https://a.example/terms": () => page("October 21, 2026"),
      "https://b.example/terms": () => page("1 September 2026"),
    }
    const dates = reader()
    expect(await dates.current()).toEqual({
      "https://a.example/terms": "2026-10-21",
      "https://b.example/terms": "2026-09-01",
    })

    answers["https://a.example/terms"] = () => page("January 5, 2027")
    answers["https://b.example/terms"] = down
    clock = 999
    expect((await dates.current())["https://a.example/terms"]).toBe("2026-10-21")

    clock = 1000
    await dates.current()
    await vi.waitFor(async () =>
      expect(await dates.current()).toEqual({
        "https://a.example/terms": "2027-01-05",
        "https://b.example/terms": "2026-09-01",
      }),
    )
  })

  it("reads again sooner while a page has no date", async () => {
    answers = {
      "https://a.example/terms": () => page("October 21, 2026"),
      "https://b.example/terms": down,
    }
    const dates = reader()
    expect(await dates.current()).toEqual({ "https://a.example/terms": "2026-10-21" })

    answers["https://b.example/terms"] = () => page("1 September 2026")
    clock = 100
    await dates.current()
    await vi.waitFor(async () =>
      expect((await dates.current())["https://b.example/terms"]).toBe("2026-09-01"),
    )
  })
})

/** Vault terms pages with no date of their own, which the reader cannot follow. */
const UNDATED = new Set(["https://docs.morpho.org/learn/resources/risks/"])

it("reads every terms page a tier's vaults link", () => {
  const targets = fileURLToPath(new URL("../../../../../targets/", import.meta.url))
  const linked = readdirSync(targets)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const target = JSON.parse(readFileSync(join(targets, name), "utf8")) as {
        holdingCopy?: Record<string, { terms: { url: string }[] }>
      }
      return Object.values(target.holdingCopy ?? {}).flatMap(({ terms }) => terms.map((t) => t.url))
    })
  expect(linked.length).toBeGreaterThan(0)
  const watched = new Set<string>(TERMS_PAGES)
  expect(linked.filter((url) => !watched.has(url) && !UNDATED.has(url))).toEqual([])
})
