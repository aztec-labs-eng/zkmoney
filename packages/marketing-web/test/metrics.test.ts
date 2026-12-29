import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  campaignOf,
  ingestUrl,
  mountMetrics,
  referrerSite,
  trafficSource,
  walletHref,
} from "../src/metrics"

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
  "start_past_tag",
  "welcome_back_verify",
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
  "footer_get_started",
  "footer_docs",
  "footer_privacy",
  "footer_trust",
  "footer_privacy_policy",
  "footer_terms",
  "github",
  "waitlist_home",
  "waitlist_wallet",
  "waitlist_general",
  "waitlist_mobile_app",
  "waitlist_card",
  "waitlist_beta",
  "waitlist_privacy_policy",
  "waitlist_terms",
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
    expect(trafficSource("https://zk.money/?utm_source=wallet", "")).toBe("wallet")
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

describe("Investments campaign attribution", () => {
  it("maps the wallet source and Investments campaign from the URL", () => {
    const url = "https://zk.money/waitlist/?interest=beta&utm_source=wallet&utm_medium=app&utm_campaign=investments"
    expect(trafficSource(url, "")).toBe("wallet")
    expect(campaignOf(url)).toBe("investments")
  })
})

describe("referrerSite", () => {
  it("maps known sites and regional search domains without returning a hostname", () => {
    const cases: [string, string | undefined][] = [
      ["https://www.google.com/search?q=zk", "google"],
      ["https://google.co.uk/search?q=zk", "google"],
      ["https://www.bing.com/", "bing"],
      ["https://duckduckgo.com/", "duckduckgo"],
      ["https://search.brave.com/search?q=zk", "brave"],
      ["https://uk.yahoo.com/", "yahoo"],
      ["https://x.com/zk_money", "x"],
      ["https://mobile.twitter.com/zk_money", "x"],
      ["https://t.co/abc", "x"],
      ["https://old.reddit.com/", "reddit"],
      ["https://t.me/zkmoney", "telegram"],
      ["https://discord.gg/abc", "discord"],
      ["https://m.youtube.com/watch?v=1", "youtube"],
      ["https://youtu.be/abc", "youtube"],
      ["https://www.linkedin.com/", "linkedin"],
      ["https://lnkd.in/abc", "linkedin"],
      ["https://m.facebook.com/", "facebook"],
      ["https://fb.com/abc", "facebook"],
      ["https://www.instagram.com/", "instagram"],
      ["https://github.com/aztec-labs-eng", "github"],
      ["https://news.ycombinator.com/", "hacker-news"],
      ["https://warpcast.com/", "farcaster"],
      ["https://aztec.network/blog", "aztec"],
      ["https://unknown.example/path", "other"],
      ["https://docs.zk.money/docs", undefined],
      ["https://sub.zk.money/docs", undefined],
      ["", undefined],
      ["not a url", undefined],
    ]
    for (const [referrer, site] of cases) expect(referrerSite(referrer), referrer).toBe(site)
  })

  it("does not treat a lookalike host as a known site", () => {
    expect(referrerSite("https://x.com.example/phishing")).toBe("other")
    expect(referrerSite("https://notgoogle.com/")).toBe("other")
    expect(referrerSite("https://github.com.evil.example/")).toBe("other")
  })
})

describe("campaignOf", () => {
  it("keeps only the closed campaign buckets", () => {
    expect(campaignOf("https://zk.money/?utm_campaign=card")).toBe("card")
    expect(campaignOf("https://zk.money/?utm_campaign=raw-campaign")).toBe("other")
    expect(campaignOf("https://zk.money/")).toBeUndefined()
  })
})

describe("marketing landing ping", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("maps the referrer to a closed site and never sends its hostname", () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: "Safari/537.36" })
    vi.stubGlobal("location", new URL("https://zk.money/?utm_campaign=private-launch"))

    const dom = new JSDOM("")
    Object.defineProperty(dom.window.document, "referrer", {
      value: "https://news.ycombinator.com/item?id=123",
    })
    mountMetrics(dom.window.document)

    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))
    expect(body.props).toEqual({
      source: "other",
      campaign: "other",
      referrer: "hacker-news",
    })
    expect(JSON.stringify(body)).not.toContain("news.ycombinator.com")
    expect(JSON.stringify(body)).not.toContain("private-launch")
  })

  it("marks a waitlist page and its campaign without sending raw UTM values", () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: "Safari/537.36" })
    vi.stubGlobal(
      "location",
      new URL("https://zk.money/waitlist/?utm_source=email&utm_campaign=waitlist"),
    )

    mountMetrics(new JSDOM("").window.document, "waitlist")

    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).props).toEqual({
      page: "waitlist",
      source: "email",
      campaign: "waitlist",
    })
  })

  it("maps an unknown campaign to other", () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: "Safari/537.36" })
    vi.stubGlobal("location", new URL("https://zk.money/card/?utm_campaign=influencer"))

    mountMetrics(new JSDOM("").window.document, "card")

    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).props).toEqual({
      page: "card",
      source: "direct",
      campaign: "other",
    })
  })

  it("sends a clicked waitlist CTA with its page", () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: "Safari/537.36" })
    vi.stubGlobal("location", new URL("https://zk.money/card/"))
    const dom = new JSDOM('<a data-cta="waitlist_beta" href="/beta/">Beta</a>')
    const doc = dom.window.document
    mountMetrics(doc, "card")
    doc.querySelector("a")!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }))

    const body = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))
    expect(body.event).toBe("marketing_cta_clicked")
    expect(body.props).toEqual({ cta: "waitlist_beta", page: "card" })
  })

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

describe("tier links", () => {
  afterEach(() => vi.unstubAllGlobals())

  const links =
    '<a href="https://wallet.zk.money/?flow=create">w</a><a href="https://docs.zk.money/docs">d</a>' +
    '<a href="https://zk.money/waitlist/">h</a><a href="https://github.com/x">g</a>' +
    '<a href="/waitlist/">r</a><a href="#faq">a</a>'

  it.each([
    ["staging.zk.money", "wallet.staging.zk.money", "docs.staging.zk.money"],
    ["zk.money", "wallet.zk.money", "docs.zk.money"],
    ["localhost", "wallet.zk.money", "docs.zk.money"],
  ])("sends %s links to its own tier's wallet and docs", (host, wallet, docs) => {
    vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response()))
    vi.stubGlobal("navigator", { userAgent: "Safari/537.36" })
    vi.stubGlobal("location", new URL(`https://${host}/`))
    const doc = new JSDOM(links, { url: `https://${host}/` }).window.document

    mountMetrics(doc)

    expect(Array.from(doc.querySelectorAll("a"), (a) => a.hostname)).toEqual([
      wallet,
      docs,
      "zk.money",
      "github.com",
      host,
      host,
    ])
    expect(doc.querySelector("a")!.href).toBe(`https://${wallet}/?flow=create&via=site`)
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

describe("waitlist call to action tags", () => {
  const pages = ["waitlist", "mobile-app", "card", "beta"]

  it.each(pages)("uses only API-forwarded CTAs on %s and tags every outgoing link", (folder) => {
    const page = new JSDOM(readFileSync(join(root, folder, "index.html"), "utf-8")).window.document
    const tagged = new Set(
      Array.from(page.querySelectorAll<HTMLElement>("[data-cta]")).map((el) => el.dataset.cta!),
    )
    for (const cta of tagged) expect(FORWARDED_CTAS.has(cta), cta).toBe(true)
    for (const a of page.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      const href = a.getAttribute("href")!
      if (href.startsWith("#") || href.startsWith("/")) continue
      expect(a.dataset.cta, a.outerHTML).toBeTruthy()
      expect(FORWARDED_CTAS.has(a.dataset.cta!), a.dataset.cta).toBe(true)
    }
    expect(page.querySelector('[data-cta="waitlist_wallet"]')).not.toBeNull()
    expect(page.querySelector('[data-cta="waitlist_privacy_policy"]')).not.toBeNull()
    expect(page.querySelector('[data-cta="waitlist_terms"]')).not.toBeNull()
    expect(page.querySelectorAll('[data-cta="waitlist_home"]')).toHaveLength(2)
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
