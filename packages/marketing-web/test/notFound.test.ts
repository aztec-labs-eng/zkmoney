import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { fillNotFound } from "../src/notFound/fillNotFound"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillNotFound(fillCopy(readFileSync(join(root, "not-found.html"), "utf-8")))
const document = new JSDOM(html).window.document as unknown as Document

// The distribution serves this page at any missing path, so it must stand on its own.
describe("not-found page", () => {
  it("ships the images, icons and font it links to in public/", () => {
    const paths = [
      ...Array.from(document.querySelectorAll("img[src]"), (img) => img.getAttribute("src")!),
      ...Array.from(
        document.querySelectorAll("link[rel~=icon], link[rel=apple-touch-icon], link[rel=preload]"),
        (link) => link.getAttribute("href")!,
      ),
    ]
    expect(paths.length).toBeGreaterThan(0)
    for (const path of paths) {
      expect(path.startsWith("/"), path).toBe(true)
      expect(existsSync(join(root, "public", path)), path).toBe(true)
    }
  })

  it("renders the shared 404 into main and ships no script", () => {
    expect(html).not.toContain("<!-- not-found -->")
    expect(document.querySelector("main .zkm-not-found h1")).not.toBeNull()
    expect(document.querySelector('main .zkm-not-found__action a[href="/"]')).not.toBeNull()
    expect(document.querySelectorAll("script")).toHaveLength(0)
  })

  it("links only home", () => {
    const hrefs = Array.from(document.querySelectorAll("a[href]"), (a) => a.getAttribute("href"))
    expect(new Set(hrefs)).toEqual(new Set(["/"]))
  })
})
