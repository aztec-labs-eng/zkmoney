import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { LoadContext, Plugin } from "@docusaurus/types"
import { afterEach, describe, expect, it } from "vitest"
import { docPages } from "../src/docs"
import sitePlugin from "../src/sitePlugin"

const SITE_DIR = fileURLToPath(new URL("..", import.meta.url))
const PAGES = docPages({ faq: false })

let outDir: string | undefined
afterEach(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
  outDir = undefined
})

/** A build output holding every page's `index.html` except `skip`, and Docusaurus's 404.html. */
function buildOutput(skip?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "docs-dist-"))
  for (const path of ["/", ...PAGES.map((page) => page.path)]) {
    if (path === skip) continue
    const file = join(dir, path, "index.html")
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `<title>${path}</title>`)
  }
  writeFileSync(join(dir, "404.html"), "<title>Page not found</title>")
  return dir
}

function postBuild(dir: string) {
  const plugin = sitePlugin({ siteDir: SITE_DIR } as LoadContext, {
    pages: PAGES,
    faq: { showDrafts: false },
    enclaveNetwork: "testnet",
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

  it.each(["/", "/docs", "/docs/withdraw", "/terms"])(
    "fails the build when %s has no index.html",
    async (path) => {
      outDir = buildOutput(path)
      const file = join(path, "index.html").slice(1)
      await expect(postBuild(outDir)).rejects.toThrow(`The build wrote no ${file}`)
    },
  )
})
