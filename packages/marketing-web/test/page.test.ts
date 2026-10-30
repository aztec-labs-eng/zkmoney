import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it } from "vitest"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = readFileSync(join(root, "index.html"), "utf-8")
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
    const srcs = Array.from(document.querySelectorAll<HTMLImageElement>("img[src]")).map((img) =>
      img.getAttribute("src")!,
    )
    const preloads = Array.from(document.querySelectorAll<HTMLLinkElement>("link[rel=preload][href]")).map(
      (l) => l.getAttribute("href")!,
    )
    const posters = Array.from(document.querySelectorAll<HTMLVideoElement>("video[poster]")).map(
      (v) => v.getAttribute("poster")!,
    )
    const sources = Array.from(document.querySelectorAll<HTMLSourceElement>("video source[src]")).map(
      (v) => v.getAttribute("src")!,
    )
    for (const path of [...srcs, ...preloads, ...posters, ...sources, "/favicon.png", "/og.png"]) {
      expect(path.startsWith("/"), path).toBe(true)
      expect(existsSync(join(root, "public", path)), path).toBe(true)
    }
  })

  it("gives every meaningful image an alt text and decorative ones an empty one", () => {
    for (const img of document.querySelectorAll("img")) expect(img.hasAttribute("alt")).toBe(true)
  })

  it("keeps every looping clip muted, inline and labelled, with a poster for the no-video case", () => {
    const clips = document.querySelectorAll<HTMLVideoElement>("video[data-clip]")
    expect(clips.length).toBeGreaterThan(0)
    for (const v of clips) {
      expect(v.hasAttribute("autoplay"), "playback is the script's call, so reduced motion can refuse it").toBe(false)
      expect(v.hasAttribute("muted")).toBe(true)
      expect(v.hasAttribute("playsinline")).toBe(true)
      expect(v.hasAttribute("poster")).toBe(true)
      expect(v.getAttribute("aria-label")).toBeTruthy()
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
    expect(document.querySelector('link[rel=canonical]')?.getAttribute("href")).toBe("https://zk.money/")
    expect(document.title).toContain("zk.money")
  })
})

describe("no-script page", () => {
  it("hides nothing until the script that reveals it has run", () => {
    expect(html).not.toMatch(/classList\.add\("js"\)/)
    expect(document.documentElement.classList.contains("js")).toBe(false)
  })
})

describe("copy", () => {
  it("uses US spelling and says funds, not money, for product actions", () => {
    const text = document.body.textContent ?? ""
    expect(text).not.toMatch(/\b(authorise|finalise|colour|behaviour|centre)\b/i)
    for (const btn of document.querySelectorAll(".btn")) expect(btn.textContent).not.toMatch(/money/i)
  })
})
