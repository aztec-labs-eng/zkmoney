import { describe, expect, it } from "vitest"
import { DOC_PAGES, docNav, downloadPageHref, resolveRoute } from "../src/docs"

const DOWNLOAD_HOST = "download.zk.money"
const DOCS_HOST = "docs.zk.money"

const ENVIRONMENTS = [
  { download: DOWNLOAD_HOST, docs: DOCS_HOST },
  { download: "download.staging.zk.money", docs: "docs.staging.zk.money" },
]

const EXPECTED_ROUTES = [
  "/docs",
  "/docs/how-it-works",
  "/docs/guides",
  "/docs/limits",
  "/docs/security-and-exit",
  "/guide",
  "/how-it-works",
]

const EXPECTED_NAV = [
  {
    group: "zk.money",
    labels: [
      "Start here",
      "How it works",
      "Using zk.money",
      "Limits and availability",
      "Security and exit",
    ],
  },
  { group: "Desktop app", labels: ["User guide", "How the desktop app works"] },
]

describe("the route table", () => {
  it("serves exactly the published routes, in order", () => {
    expect(Object.keys(DOC_PAGES)).toEqual(EXPECTED_ROUTES)
  })

  it("titles every page", () => {
    for (const path of EXPECTED_ROUTES) {
      expect(DOC_PAGES[path].title.length).toBeGreaterThan(0)
      expect(DOC_PAGES[path].markdown.length).toBeGreaterThan(0)
    }
  })
})

describe("resolveRoute", () => {
  const docsIndex = { kind: "doc", path: "/docs", page: DOC_PAGES["/docs"] }

  it("serves the download page at the root of every host but a docs host", () => {
    for (const environment of ENVIRONMENTS) {
      expect(resolveRoute("/", environment.download)).toEqual({ kind: "download" })
    }
    expect(resolveRoute("/", "localhost")).toEqual({ kind: "download" })
    expect(resolveRoute("/", "desktop-download-web-pr-1-zkpassport.vercel.app")).toEqual({
      kind: "download",
    })
  })

  it("serves the docs index at the root of every environment's docs host", () => {
    for (const environment of ENVIRONMENTS) {
      expect(resolveRoute("/", environment.docs)).toEqual(docsIndex)
    }
  })

  it("serves the download page for an empty pathname", () => {
    expect(resolveRoute("", DOWNLOAD_HOST)).toEqual({ kind: "download" })
    expect(resolveRoute("", DOCS_HOST)).toEqual(docsIndex)
  })

  it("serves a doc for every route in the table on either host, and reports its path", () => {
    for (const host of [DOWNLOAD_HOST, DOCS_HOST]) {
      for (const path of EXPECTED_ROUTES) {
        expect(resolveRoute(path, host)).toEqual({ kind: "doc", path, page: DOC_PAGES[path] })
      }
    }
  })

  it("ignores trailing slashes", () => {
    expect(resolveRoute("/guide/", DOWNLOAD_HOST)).toEqual({
      kind: "doc",
      path: "/guide",
      page: DOC_PAGES["/guide"],
    })
    expect(resolveRoute("///", DOWNLOAD_HOST)).toEqual({ kind: "download" })
    expect(resolveRoute("///", DOCS_HOST)).toEqual(docsIndex)
  })

  it("reports an unknown path as not found on either host", () => {
    expect(resolveRoute("/nope", DOWNLOAD_HOST)).toEqual({ kind: "not-found" })
    expect(resolveRoute("/nope", DOCS_HOST)).toEqual({ kind: "not-found" })
    expect(resolveRoute("/guide/extra", DOWNLOAD_HOST)).toEqual({ kind: "not-found" })
  })

  it("does not mistake an inherited object key for a page", () => {
    expect(resolveRoute("/constructor", DOWNLOAD_HOST)).toEqual({ kind: "not-found" })
    expect(resolveRoute("/__proto__", DOWNLOAD_HOST)).toEqual({ kind: "not-found" })
    expect(resolveRoute("/toString", DOWNLOAD_HOST)).toEqual({ kind: "not-found" })
  })
})

describe("downloadPageHref", () => {
  it("leaves a docs host for the download host of the same environment", () => {
    for (const environment of ENVIRONMENTS) {
      expect(downloadPageHref(environment.docs)).toBe(`https://${environment.download}/`)
    }
  })

  it("stays on the current origin everywhere else", () => {
    for (const environment of ENVIRONMENTS) {
      expect(downloadPageHref(environment.download)).toBe("/")
    }
    expect(downloadPageHref("localhost")).toBe("/")
    expect(downloadPageHref("desktop-download-web-pr-1-zkpassport.vercel.app")).toBe("/")
  })
})

describe("docNav", () => {
  it("builds exactly the published sidebar, in order", () => {
    expect(
      docNav().map((group) => ({ group: group.group, labels: group.items.map((i) => i.label) })),
    ).toEqual(EXPECTED_NAV)
  })

  it("lists every page, because nav is not optional", () => {
    const listed = docNav().flatMap((group) => group.items.map((item) => item.path))
    expect(listed.sort()).toEqual([...EXPECTED_ROUTES].sort())
  })

  it("resolves every path it lists", () => {
    for (const group of docNav()) {
      for (const item of group.items) {
        expect(resolveRoute(item.path, DOCS_HOST).kind).toBe("doc")
      }
    }
  })
})

describe("bundled markdown", () => {
  it("has no internal link that leads nowhere", () => {
    for (const [path, page] of Object.entries(DOC_PAGES)) {
      const links = [...page.markdown.matchAll(/\]\((\/[^)\s]*)\)/g)].map((match) => match[1])
      for (const link of links) {
        expect(resolveRoute(link, DOCS_HOST).kind, `${path} links to ${link}`).not.toBe("not-found")
      }
    }
  })
})
