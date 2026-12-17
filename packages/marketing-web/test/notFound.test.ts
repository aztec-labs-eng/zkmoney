import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { describe, expect, it } from "vitest"
import { fillCopy } from "../src/fillCopy"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillCopy(readFileSync(join(root, "not-found.html"), "utf-8"))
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

  it("stays out of search and links only home", () => {
    expect(document.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex")
    const hrefs = Array.from(document.querySelectorAll("a[href]"), (a) => a.getAttribute("href"))
    expect(new Set(hrefs)).toEqual(new Set(["/"]))
  })

  it("has one h1", () => {
    expect(document.querySelectorAll("h1")).toHaveLength(1)
  })
})
