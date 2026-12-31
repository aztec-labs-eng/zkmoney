import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { faqPage, sitemap } from "../src/structuredData"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillCopy(readFileSync(join(root, "index.html"), "utf-8"))
const document = new JSDOM(html).window.document as unknown as Document

/** Every host the page may send a visitor to. A link anywhere else is a mistake, not a feature. */
const ALLOWED_HOSTS = new Set([
  "wallet.zk.money",
  "docs.zk.money",
  "github.com",
  "ethbeat.org",
  "x.com",
])

const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))

describe("links", () => {
  it("only leaves for known zk.money hosts and GitHub, over https", () => {
    for (const a of anchors) {
      const href = a.getAttribute("href")!
      if (!/^[a-z]+:/i.test(href)) continue
      const url = new URL(href)
      expect(url.protocol, href).toBe("https:")
      expect(ALLOWED_HOSTS.has(url.hostname), href).toBe(true)
    }
  })

  it("opens off-site links in a new tab and keeps zk.money links in the same one", () => {
    for (const a of anchors) {
      const href = a.getAttribute("href")!
      if (!/^https:/.test(href)) continue
      const offSite = !new URL(href).hostname.endsWith("zk.money")
      expect(a.getAttribute("target"), href).toBe(offSite ? "_blank" : null)
      if (offSite) {
        expect(a.getAttribute("rel"), href).toContain("noopener")
        expect(a.querySelector(".sr-only")?.textContent, href).toContain("opens in a new tab")
      }
    }
  })

  it("resolves every in-page anchor to an element", () => {
    for (const a of anchors) {
      const href = a.getAttribute("href")!
      if (!href.startsWith("#")) continue
      expect(document.getElementById(href.slice(1)), href).not.toBeNull()
    }
  })

  it("points Security at the Your key is you section", () => {
    const security = Array.from(
      document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Site"] a'),
    ).filter((a) => a.textContent?.trim() === "Security")
    expect(security.length).toBeGreaterThan(0)
    for (const a of security) expect(a.getAttribute("href")).toBe("#passkeys")
  })

  it("keeps exactly one CTA in the hero", () => {
    const heroLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>(".hero a[href]"))
    expect(heroLinks.map((a) => a.getAttribute("href"))).toEqual([
      "https://wallet.zk.money/?flow=create",
    ])
    expect(heroLinks[0]?.textContent).toContain("Create account")
  })

  it("keeps one static accessible rotating line and the full phrase list in one array", () => {
    const rotator = document.querySelector("[data-hero-rotator]")
    expect(rotator?.querySelector(".sr-only")?.textContent).toContain(
      "Your balance is nobody's business.",
    )
    expect(rotator?.getAttribute("aria-live")).not.toBe("polite")
    const phrases = JSON.parse(
      rotator?.querySelector(".hero__rotator-line")?.getAttribute("data-phrases") ?? "[]",
    )
    expect(phrases).toEqual([
      "Your balance is nobody's business.",
      "Send money without showing your activity.",
      "Request money without exposing your wallet.",
      "Send money without asking for an address.",
      "Split the bill without chasing anyone.",
      "Earn on savings, take it out any time.",
    ])
    expect(rotator?.querySelectorAll(".hero__rotator-line")).toHaveLength(1)
  })

  it("moves the promises under the tag section lede", () => {
    expect(document.querySelector(".hero .hero__promises")).toBeNull()
    const promises = document.querySelector(".tags__copy .tags__promises")
    expect(promises?.previousElementSibling?.classList.contains("tags__lede")).toBe(true)
    expect(promises?.querySelectorAll("li")).toHaveLength(3)
    expect(promises?.textContent).toContain("No seed phrase")
    expect(promises?.textContent).not.toContain("Free payments")
    expect(promises?.textContent).toContain("Self-custodial")
    expect(promises?.textContent).toContain("Open source")
  })

  it("sends every create-account and sign-in call to action to its wallet flow", () => {
    const flows: Record<string, string> = {
      nav_wallet: "https://wallet.zk.money/?flow=create",
      menu_wallet: "https://wallet.zk.money/?flow=create",
      hero_wallet: "https://wallet.zk.money/?flow=create",
      overview_wallet: "https://wallet.zk.money/?flow=create",
      invest_wallet: "https://wallet.zk.money/?flow=create",
      savings_wallet: "https://wallet.zk.money/?flow=create",
      start_tag_wallet: "https://wallet.zk.money/?flow=tag",
      start_past_tag: "https://wallet.zk.money/?welcome-back",
      nav_sign_in: "https://wallet.zk.money/enter",
      menu_sign_in: "https://wallet.zk.money/enter",
      footer_wallet: "https://wallet.zk.money/enter",
    }
    for (const [cta, href] of Object.entries(flows)) {
      const a = document.querySelector<HTMLAnchorElement>(`[data-cta="${cta}"]`)
      expect(a?.getAttribute("href"), cta).toBe(href)
    }
  })

  it("never links to the bare wallet, which opens the invitation page", () => {
    const bare = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]")).filter((a) => {
      const url = new URL(a.getAttribute("href")!, "https://zk.money")
      return url.hostname === "wallet.zk.money" && url.pathname === "/" && !url.search
    })
    expect(bare.map((a) => a.dataset.cta)).toEqual([])
  })

  it("offers Sign in and Create account in the top bar and the phone menu from the first paint", () => {
    const actions = document.querySelector(".nav__actions")!
    expect(
      Array.from(actions.querySelectorAll("a")).map((a) => [a.dataset.cta, a.textContent?.trim()]),
    ).toEqual([
      ["nav_sign_in", "Sign in"],
      ["nav_wallet", "Create account"],
    ])
    for (const cta of ["nav_sign_in", "nav_wallet", "menu_wallet", "menu_sign_in"]) {
      const a = document.querySelector<HTMLElement>(`[data-cta="${cta}"]`)!
      expect(a.closest("[inert], [aria-hidden=true]"), cta).toBeNull()
    }
  })
})

describe("assets", () => {
  it("references only files that ship in public/", () => {
    const srcs = Array.from(document.querySelectorAll<HTMLImageElement>("img[src]")).map(
      (img) => img.getAttribute("src")!,
    )
    const preloads = Array.from(
      document.querySelectorAll<HTMLLinkElement>("link[rel=preload][href]"),
    ).map((l) => l.getAttribute("href")!)
    const posters = Array.from(document.querySelectorAll<HTMLVideoElement>("video[poster]")).map(
      (v) => v.getAttribute("poster")!,
    )
    const sources = Array.from(
      document.querySelectorAll<HTMLSourceElement>("video source[src]"),
    ).map((v) => v.getAttribute("src")!)
    for (const path of [...srcs, ...preloads, ...posters, ...sources, "/favicon.png", "/og.png"]) {
      expect(path.startsWith("/"), path).toBe(true)
      expect(existsSync(join(root, "public", path)), path).toBe(true)
    }
  })

  it("gives every meaningful image an alt text and hides decorative ones", () => {
    for (const img of document.querySelectorAll("img")) {
      const alt = img.getAttribute("alt")
      expect(alt, img.outerHTML).not.toBeNull()
      if (alt === "") expect(img.getAttribute("aria-hidden"), img.outerHTML).toBe("true")
    }
  })
})

describe("social card", () => {
  it("carries absolute og and twitter metadata", () => {
    const meta = (sel: string) => document.querySelector(sel)?.getAttribute("content")
    expect(meta('meta[property="og:image"]')).toBe("https://zk.money/og.png")
    expect(meta('meta[property="og:url"]')).toBe("https://zk.money/")
    expect(meta('meta[name="twitter:card"]')).toBe("summary_large_image")
    expect(document.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(
      "https://zk.money/",
    )
    expect(document.title).toContain("zk.money")
  })
})

describe("search metadata", () => {
  const meta = (sel: string) => document.querySelector(sel)?.getAttribute("content")

  it("matches the page title and description across search and social cards", () => {
    const description = meta('meta[name="description"]')
    expect(description).toBeTruthy()
    expect(meta('meta[property="og:title"]')).toBe(document.title)
    expect(meta('meta[name="twitter:title"]')).toBe(document.title)
    expect(meta('meta[property="og:description"]')).toBe(description)
    expect(meta('meta[name="twitter:description"]')).toBe(description)
    expect(document.querySelector('meta[name="keywords"]')).toBeNull()
  })

  it("declares the social image at its real size", () => {
    const png = readFileSync(join(root, "public", "og.png"))
    expect(meta('meta[property="og:image:width"]')).toBe(String(png.readUInt32BE(16)))
    expect(meta('meta[property="og:image:height"]')).toBe(String(png.readUInt32BE(20)))
  })

  it("ships the icons, manifest and robots file it links to", () => {
    for (const l of document.querySelectorAll<HTMLLinkElement>(
      'link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]',
    )) {
      expect(existsSync(join(root, "public", l.getAttribute("href")!)), l.outerHTML).toBe(true)
    }
    const manifest = JSON.parse(readFileSync(join(root, "public", "site.webmanifest"), "utf-8"))
    for (const icon of manifest.icons)
      expect(existsSync(join(root, "public", icon.src)), icon.src).toBe(true)
    expect(readFileSync(join(root, "public", "robots.txt"), "utf-8")).toContain(
      "Sitemap: https://zk.money/sitemap.xml",
    )
  })

  it("carries valid JSON-LD for the organization, site and app", () => {
    const blocks = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map(
      (s) => JSON.parse(s.textContent!),
    )
    const types = blocks
      .flatMap((b) => b["@graph"] ?? [b])
      .map((n: { "@type": string }) => n["@type"])
    expect(types).toEqual(
      expect.arrayContaining(["Organization", "WebSite", "SoftwareApplication"]),
    )
    const app = blocks
      .flatMap((b) => b["@graph"] ?? [b])
      .find((n) => n["@type"] === "SoftwareApplication")
    expect(app.description).toBe(meta('meta[name="description"]'))
  })

  it("keeps general waitlist entry points separate from campaign pages", () => {
    const general = Array.from(document.querySelectorAll<HTMLAnchorElement>("a")).filter((a) =>
      ["strip_waitlist", "menu_waitlist", "closing_waitlist", "footer_waitlist"].includes(
        a.dataset.cta ?? "",
      ),
    )
    expect(general.length).toBe(4)
    for (const a of general) expect(a.getAttribute("href")).toBe("/waitlist/")
  })

  it("indexes only the launch pages while the campaign pages stay out of the build", () => {
    const xml = sitemap("2026-12-17")
    expect(xml).toContain("https://zk.money/")
    expect(xml).toContain("https://zk.money/waitlist/")
    for (const page of ["/mobile-app/", "/card/", "/beta/"]) expect(xml).not.toContain(page)
  })

  it("builds FAQPage from every FAQ item", () => {
    const faq = faqPage(html)
    const items = Array.from(document.querySelectorAll(".faq__item"))
    expect(faq.mainEntity).toHaveLength(items.length)
    faq.mainEntity.forEach((q, i) => {
      expect(q.name).toBe(items[i].querySelector("summary")!.textContent!.trim())
      expect(q.acceptedAnswer.text).toBe(
        items[i].querySelector("p")!.textContent!.replace(/\s+/g, " ").trim(),
      )
    })
  })
})

describe("headings", () => {
  it("has one h1", () => {
    const h1 = document.querySelectorAll("h1")
    expect(h1).toHaveLength(1)
  })

  it("reads each line-broken heading as one sentence", () => {
    for (const br of document.querySelectorAll("h1 br, h2 br, h3 br")) {
      expect(br.previousSibling?.textContent, br.parentElement!.outerHTML).toMatch(/\s$/)
    }
  })
})

describe("no-script page", () => {
  it("hides nothing until the script that reveals it has run", () => {
    expect(html).not.toMatch(/classList\.add\("js"\)/)
    expect(document.documentElement.classList.contains("js")).toBe(false)
  })
})

describe("closing artwork", () => {
  it("uses the same dollar on both sides of the phone", () => {
    const dollars = Array.from(document.querySelectorAll<HTMLImageElement>("[data-closing-logo]"))
    expect(dollars).toHaveLength(2)
    for (const img of dollars) expect(img.getAttribute("src")).toBe("/home/dollar-3d.webp")
  })
})

describe("copy", () => {
  it("removes the Savings year tabs and keeps the ten-year result", () => {
    expect(document.querySelector("[data-savings-years]")).toBeNull()
    expect(document.querySelector(".savings__years")).toBeNull()
    expect(document.querySelector(".savings__could")?.textContent).toContain("10 years")
  })

  it("uses US spelling, the paylink word and no money in button labels", () => {
    const text = document.body.textContent ?? ""
    expect(text).not.toMatch(/\b(authorise|finalise|colour|behaviour|centre)\b/i)
    expect(text).not.toMatch(/\bpay[ -]links?\b/i)
    for (const btn of document.querySelectorAll(".btn"))
      expect(btn.textContent).not.toMatch(/money/i)
  })
})
