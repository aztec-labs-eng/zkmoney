import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it } from "vitest"
import { ingestUrl, trafficSource, walletHref } from "../src/metrics"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = readFileSync(join(root, "index.html"), "utf-8")
const document = new JSDOM(html).window.document as unknown as Document

/** zkmoney-api's FORWARDED_PROPS `cta` enum: a value outside it never reaches PostHog. */
const FORWARDED_CTAS = new Set([
  "nav_wallet",
  "hero_wallet",
  "features_wallet",
  "closing_wallet",
  "closing_docs",
  "footer_wallet",
  "footer_desktop",
  "faq_desktop",
  "github",
])

describe("ingest", () => {
  it("sends the apex to production and every other host to staging", () => {
    expect(ingestUrl("zk.money")).toBe("https://wallet.zk.money/svc/usage/events")
    expect(ingestUrl("www.zk.money")).toBe("https://wallet.zk.money/svc/usage/events")
    for (const host of ["staging.zk.money", "marketing-web-abc.vercel.app", "localhost"]) {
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

describe("walletHref", () => {
  it("carries the visit's utm tags to the wallet", () => {
    const href = walletHref(
      "https://wallet.zk.money/",
      "https://zk.money/?utm_source=x-ads&utm_campaign=launch&other=1",
      "https://t.co/abc",
    )
    expect(href).toBe("https://wallet.zk.money/?utm_source=x-ads&utm_campaign=launch")
  })

  it("names the referrer's host when the visit has no utm_source", () => {
    expect(walletHref("https://wallet.zk.money/", "https://zk.money/", "https://t.co/abc")).toBe(
      "https://wallet.zk.money/?ref=t.co",
    )
    expect(walletHref("https://wallet.zk.money/", "https://zk.money/", "")).toBe(
      "https://wallet.zk.money/",
    )
  })
})

describe("call to action tags", () => {
  const tagged = Array.from(document.querySelectorAll<HTMLElement>("[data-cta]"))

  it("uses only values the API forwards", () => {
    for (const el of tagged) expect(FORWARDED_CTAS.has(el.dataset.cta!), el.dataset.cta).toBe(true)
  })

  it("tags every link to the wallet", () => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>(
      'a[href^="https://wallet.zk.money"]',
    )) {
      expect(a.dataset.cta, a.outerHTML).toBeTruthy()
    }
  })
})
