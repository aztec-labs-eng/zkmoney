import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { LoadContext, Plugin } from "@docusaurus/types"
import { afterEach, describe, expect, it } from "vitest"
import { writeMarkdownCopies } from "../src/content"
import { docPages, markdownPath } from "../src/docs"
import sitePlugin from "../src/sitePlugin"

const SITE_DIR = fileURLToPath(new URL("..", import.meta.url))
const PAGES = docPages({ faq: false })

let outDir: string | undefined
afterEach(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
  outDir = undefined
})

/**
 * A build output holding every page's `index.html` and markdown copy except the file `skip`, and
 * Docusaurus's 404.html.
 */
function buildOutput(skip?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "docs-dist-"))
  const files = [
    ...["/", ...PAGES.map((page) => page.path)].map((path) => join(path, "index.html")),
    ...PAGES.map(markdownPath),
  ]
  for (const path of files) {
    if (path === skip) continue
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, path)
  }
  writeFileSync(join(dir, "404.html"), "<title>Page not found</title>")
  return dir
}

function postBuild(dir: string) {
  const plugin = sitePlugin({ siteDir: SITE_DIR } as LoadContext, {
    pages: PAGES,
    faq: { showDrafts: false },
    markdownDir: join(SITE_DIR, "generated-markdown"),
  })
  return plugin.postBuild?.({ outDir: dir } as Parameters<NonNullable<Plugin["postBuild"]>>[0])
}

describe("the site plugin's post-build step", () => {
  it("writes the files the CDN and crawlers read when every page is where the CDN looks", async () => {
    outDir = buildOutput()
    await postBuild(outDir)
    expect(readFileSync(join(outDir, "not-found.html"), "utf8")).toBe(
      "<title>Page not found</title>",
    )
    for (const file of ["robots.txt", "llms.txt", "llms-full.txt"])
      expect(existsSync(join(outDir, file))).toBe(true)
  })

  it.each([
    "/index.html",
    "/docs/index.html",
    "/docs/withdraw/index.html",
    "/terms/index.html",
    "/docs.md",
    "/docs/withdraw.md",
    "/terms.md",
    "/privacy-policy.md",
  ])("fails the build when it wrote no %s", async (path) => {
    outDir = buildOutput(path)
    await expect(postBuild(outDir)).rejects.toThrow(`The build wrote no ${path.slice(1)}`)
  })
})

describe("the markdown copies", () => {
  it("serve every page's markdown, the legal pages included, at its route plus .md", () => {
    outDir = mkdtempSync(join(tmpdir(), "docs-md-"))
    writeMarkdownCopies(join(SITE_DIR, "content"), outDir, PAGES)
    for (const page of PAGES) {
      const source = readFileSync(join(SITE_DIR, "content", `${page.id}.md`), "utf8")
      expect(readFileSync(join(outDir, markdownPath(page)), "utf8")).toBe(`${source.trim()}\n`)
    }
    expect(PAGES.map(markdownPath)).toEqual(
      expect.arrayContaining(["/docs.md", "/docs/fees.md", "/terms.md", "/privacy-policy.md"]),
    )
  })
})
