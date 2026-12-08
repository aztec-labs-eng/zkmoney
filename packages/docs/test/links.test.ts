import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"

const PUBLIC_REPO = "https://github.com/aztec-labs-eng/zkmoney"
const DOWNLOAD_PREFIX = `${PUBLIC_REPO}/releases/latest/download/`
const CONTENT_DIR = fileURLToPath(new URL("../content", import.meta.url))

const RELEASE_ASSETS = [
  "SHA256SUMS",
  "zkmoney-desktop-linux-x86_64.AppImage",
  "zkmoney-desktop-mac-arm64.dmg",
  "zkmoney-desktop-mac-x64.dmg",
  "zkmoney-desktop-windows-setup.exe",
]

/** A page's links: markdown links and autolinks. */
function markdownLinks(markdown: string): string[] {
  return [
    ...[...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]),
    ...[...markdown.matchAll(/<(https?:\/\/[^>\s]+)>/g)].map((match) => match[1]),
  ]
}

function downloads(links: string[]): string[] {
  return links
    .filter((href) => href.startsWith(DOWNLOAD_PREFIX))
    .map((href) => href.slice(DOWNLOAD_PREFIX.length))
}

describe("the release and source links", () => {
  let texts: string[]
  let docs: Map<string, string[]>
  let pages: string[][]

  beforeAll(() => {
    const markdown = readdirSync(CONTENT_DIR)
      .filter((name) => name.endsWith(".md"))
      .map((name) => [name, readFileSync(join(CONTENT_DIR, name), "utf8")] as const)
    docs = new Map(markdown.map(([name, text]) => [name, markdownLinks(text)]))
    texts = markdown.map(([, text]) => text)
    pages = [...docs.values()]
  })

  it("never point at obsolete repository or mirror release links", () => {
    for (const text of texts) expect(text).not.toContain("aztec-labs-eng/obsidion-wallet")
    for (const links of pages) {
      for (const href of links) {
        expect(href).not.toMatch(
          /^https:\/\/github\.com\/aztec-labs-eng\/zkmoney-public\/releases(?:[/?#]|$)/,
        )
      }
    }
  })

  it("name only assets that the public release publishes", () => {
    for (const links of pages)
      for (const name of downloads(links)) expect(RELEASE_ASSETS).toContain(name)
  })

  it("offer every installer, the checksums and the release list on the download page", () => {
    const download = docs.get("download.md") ?? []
    expect(new Set(downloads(download))).toEqual(new Set(RELEASE_ASSETS))
    expect(download).toContain(`${PUBLIC_REPO}/releases`)
  })

  it("link the download page and the checksums from the desktop guide", () => {
    const desktop = docs.get("desktop.md") ?? []
    expect(desktop).toContain("/docs/download")
    expect(downloads(desktop)).toContain("SHA256SUMS")
  })
})
