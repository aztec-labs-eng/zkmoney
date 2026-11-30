import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { prerenderHome, prerenderRoutes } from "../src/prerenderEntry"

const PUBLIC_REPO = "https://github.com/aztec-labs-eng/zkmoney"
const DOWNLOAD_PREFIX = `${PUBLIC_REPO}/releases/latest/download/`

const RELEASE_ASSETS = [
  "SHA256SUMS",
  "zkmoney-desktop-linux-x86_64.AppImage",
  "zkmoney-desktop-mac-arm64.dmg",
  "zkmoney-desktop-mac-x64.dmg",
  "zkmoney-desktop-windows-setup.exe",
]

function hrefs(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1])
}

function downloads(html: string): string[] {
  return hrefs(html)
    .filter((href) => href.startsWith(DOWNLOAD_PREFIX))
    .map((href) => href.slice(DOWNLOAD_PREFIX.length))
}

describe("the release and source links", () => {
  let home: string
  let pages: string[]

  beforeAll(() => {
    vi.stubGlobal("navigator", undefined)
    home = prerenderHome()
    pages = [home, ...prerenderRoutes().map((route) => route.html)]
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it("never point at obsolete repository or mirror release links", () => {
    for (const html of pages) {
      expect(html).not.toContain("aztec-labs-eng/obsidion-wallet")
      for (const href of hrefs(html))
        expect(href).not.toMatch(/^https:\/\/github\.com\/aztec-labs-eng\/zkmoney-public\/releases(?:[/?#]|$)/)
    }
  })

  it("name only assets that the public release publishes", () => {
    for (const html of pages)
      for (const name of downloads(html)) expect(RELEASE_ASSETS).toContain(name)
  })

  it("offer every installer, the checksums and the release list on the home page", () => {
    expect(new Set(downloads(home))).toEqual(new Set(RELEASE_ASSETS))
    expect(hrefs(home)).toContain(`${PUBLIC_REPO}/releases`)
  })

  it("link the download page and the checksums from the desktop guide", () => {
    const desktop = prerenderRoutes().find((route) => route.path === "/docs/desktop")
    expect(desktop && hrefs(desktop.html)).toContain("https://download.zk.money")
    expect(desktop && downloads(desktop.html)).toContain("SHA256SUMS")
  })
})
