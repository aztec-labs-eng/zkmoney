import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ingestUrl, mountMetrics, trafficSource, walletHref } from "../src/metrics"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = readFileSync(join(root, "index.html"), "utf-8")
const document = new JSDOM(html).window.document as unknown as Document

/** zkmoney-api's FORWARDED_PROPS `cta` enum: a value outside it never reaches PostHog. */
const FORWARDED_CTAS = new Set([
  "nav_wallet",
  "nav_sign_in",
  "menu_wallet",
  "menu_sign_in",
  "menu_waitlist",
  "strip_waitlist",
  "hero_wallet",
  "hero_card",
  "overview_wallet",
  "privacy_ethbeat",
  "savings_wallet",
  "invest_wallet",
  "oxide_docs",
  "oxide_github",
  "start_random_wallet",
  "start_tag_wallet",
  "start_fees",
  "how_privacy",
  "closing_wallet",
  "closing_waitlist",
  "footer_waitlist",
  "footer_x",
  "closing_docs",
  "footer_wallet",
  "footer_desktop",
  "faq_desktop",
  "faq_limits",
  "passkeys_docs",
  "how_docs",
  "how_trust",
  "footer_get_started",
  "footer_docs",
  "footer_privacy",
  "footer_trust",
  "footer_privacy_policy",
  "footer_terms",
  "github",
])

/** zkmoney-api's FORWARDED_PROPS `section` enum. */
const FORWARDED_SECTIONS = new Set([
  "overview",
  "private",
  "tags",
  "paylinks",
  "receive",
  "savings",
  "invest",
  "passkeys",
  "oxide",
  "start",
  "how",
  "faq",
  "closing",
  "footer",
])

describe("ingest", () => {
  it("sends the apex to production and every other host to staging", () => {
    expect(ingestUrl("zk.money")).toBe("https://wallet.zk.money/svc/usage/events")
    expect(ingestUrl("www.zk.money")).toBe("https://wallet.zk.money/svc/usage/events")
    for (const host of ["staging.zk.money", "marketing-preview.example.test", "localhost"]) {
      expect(ingestUrl(host)).toBe("https://wallet.staging.zk.money/svc/usage/events")
    }
  })
})

describe("trafficSource", () => {
  it("takes a known utm_source, and any other tag as other", () => {
    expect(trafficSource("https://zk.money/?utm_source=x-ads", "")).toBe("x-ads")
    expect(trafficSource("https://zk.money/?utm_source=newsletter", "")).toBe("other")
  })

  it("falls back to the referrer's site", () => {
    expect(trafficSource("https://zk.money/", "https://www.google.com/")).toBe("search")
    expect(trafficSource("https://zk.money/", "https://t.co/abc")).toBe("x-post")
    expect(trafficSource("https://zk.money/", "https://news.ycombinator.com/")).toBe("other")
    expect(trafficSource("https://zk.money/", "https://docs.zk.money/docs")).toBe("direct")
    expect(trafficSource("https://zk.money/", "")).toBe("direct")
  })
})

describe("marketing landing ping", () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    [
      "Mobile/23H128 Twitter for iPhone/12.39",
      "?utm_source=x-ads",
      { source: "x-ads", in_app: "ios_x" },
    ],
    ["Mobile Safari/537.36 TwitterAndroid/12.45", "", { source: "direct", in_app: "android_x" }],
    ["Mobile Safari/537.36", "?utm_source=x-ads", { source: "x-ads" }],
    ["Twitterbot/1.0", "", { source: "direct" }],
  ] as const)("classifies %s without sending the user agent", (userAgent, query, props) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent })
    vi.stubGlobal("location", new URL(`https://zk.money/${query}`))

    mountMetrics(new JSDOM("").window.document)

    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      event: "marketing_landing_view",
      platform: "marketing-web",
      app_version: "1",
      props,
    })
  })
})

describe("walletHref", () => {
  it("carries the visit's utm tags to the wallet", () => {
    const href = walletHref(
      "https://wallet.zk.money/",
      "https://zk.money/?utm_source=x-ads&utm_campaign=launch&other=1",
      "https://t.co/abc",
    )
    expect(href).toBe("https://wallet.zk.money/?utm_source=x-ads&utm_campaign=launch&via=site")
  })

  it("names the referrer's host when the visit has no utm_source", () => {
    expect(walletHref("https://wallet.zk.money/", "https://zk.money/", "https://t.co/abc")).toBe(
      "https://wallet.zk.money/?ref=t.co&via=site",
    )
    expect(walletHref("https://wallet.zk.money/", "https://zk.money/", "")).toBe(
      "https://wallet.zk.money/?via=site",
    )
  })
})

describe("call to action tags", () => {
  const tagged = Array.from(document.querySelectorAll<HTMLElement>("[data-cta]"))

  it("uses only values the API forwards", () => {
    for (const el of tagged) expect(FORWARDED_CTAS.has(el.dataset.cta!), el.dataset.cta).toBe(true)
  })

  it("tags every link that leaves the page", () => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href^="https://"]')) {
      if (a.closest("head")) continue
      expect(a.dataset.cta, a.outerHTML).toBeTruthy()
    }
  })

  it("gives every link its own tag, so a click names one place on the page", () => {
    const values = tagged.map((el) => el.dataset.cta!)
    const shared = new Set(["github"])
    for (const v of values)
      if (!shared.has(v))
        expect(
          values.filter((x) => x === v),
          v,
        ).toHaveLength(1)
  })
})

describe("section tags", () => {
  it("uses only values the API forwards, once each", () => {
    const sections = Array.from(
      document.querySelectorAll<HTMLElement>("[data-section]"),
      (el) => el.dataset.section!,
    )
    expect(new Set(sections)).toEqual(FORWARDED_SECTIONS)
    expect(sections).toHaveLength(FORWARDED_SECTIONS.size)
  })
})
