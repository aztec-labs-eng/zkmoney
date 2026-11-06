import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it } from "vitest"
import { fillCopy, placeholder } from "../src/fillCopy"
import { faqPage } from "../src/structuredData"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const template = readFileSync(join(root, "index.html"), "utf-8")
const html = fillCopy(template)
const document = new JSDOM(html).window.document as unknown as Document

/** Every host the page may send a visitor to. A link anywhere else is a mistake, not a feature. */
const ALLOWED_HOSTS = new Set([
  "wallet.zk.money",
  "docs.zk.money",
  "download.zk.money",
  "github.com",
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

  it("sends the primary calls to action to the wallet", () => {
    const primary = anchors.filter((a) => a.classList.contains("btn--primary"))
    expect(primary.length).toBeGreaterThanOrEqual(2)
    for (const a of primary) expect(a.getAttribute("href")).toBe("https://wallet.zk.money")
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

  it("plays the film with sound only from the dialog, never on autoplay", () => {
    const film = document.querySelector<HTMLVideoElement>("[data-film-video]")!
    expect(film.hasAttribute("autoplay")).toBe(false)
    expect(film.hasAttribute("controls")).toBe(true)
    expect(film.closest("dialog")).not.toBeNull()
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
    expect(h1[0].textContent).toBe("Your money, private by default")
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

describe("copy", () => {
  it("lives in copy.ts, not in index.html", () => {
    const page = new JSDOM(template).window.document
    const prose = [
      page.title,
      page.body.textContent ?? "",
      ...Array.from(page.querySelectorAll("[alt], [aria-label]")).flatMap((el) => [
        el.getAttribute("alt") ?? "",
        el.getAttribute("aria-label") ?? "",
      ]),
      ...Array.from(page.querySelectorAll("meta[content]"))
        .filter((m) =>
          /description|title|alt/.test(m.getAttribute("name") ?? m.getAttribute("property")!),
        )
        .map((m) => m.getAttribute("content")!),
    ]
    for (const text of prose)
      expect(text.replace(new RegExp(placeholder, "g"), "").replace(/zk\.money/g, ""), text).not.toMatch(/[a-z]/i)
    expect(html).not.toContain("{{")
  })

  it("uses US spelling and says funds, not money, for product actions", () => {
    const text = document.body.textContent ?? ""
    expect(text).not.toMatch(/\b(authorise|finalise|colour|behaviour|centre)\b/i)
    expect(text).not.toMatch(/\bpay[ -]links?\b/i)
    for (const btn of document.querySelectorAll(".btn"))
      expect(btn.textContent).not.toMatch(/money/i)
  })
})
