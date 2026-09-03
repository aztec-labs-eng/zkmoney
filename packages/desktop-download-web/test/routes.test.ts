import { describe, expect, it } from "vitest"
import { DOC_PAGES, docNav, resolveRoute } from "../src/docs"

const EXPECTED_ROUTES = [
  "/docs",
  "/docs/get-started",
  "/docs/deposit",
  "/docs/send-and-receive",
  "/docs/withdraw",
  "/docs/limits",
  "/docs/trust-and-exit",
  "/docs/glossary",
  "/docs/faq",
  "/guide",
  "/how-it-works",
]

const EXPECTED_NAV = [
  {
    group: "zk.money",
    labels: [
      "Overview",
      "Get started",
      "Put money in",
      "Send and receive money",
      "Take money out",
      "Limits and availability",
      "Trust and exit",
      "Glossary",
      "FAQ",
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
  it("serves the download page at the root", () => {
    expect(resolveRoute("/")).toEqual({ kind: "download" })
  })

  it("serves the download page for an empty pathname", () => {
    expect(resolveRoute("")).toEqual({ kind: "download" })
  })

  it("serves a doc for every route in the table, and reports its path", () => {
    for (const path of EXPECTED_ROUTES) {
      expect(resolveRoute(path)).toEqual({ kind: "doc", path, page: DOC_PAGES[path] })
    }
  })

  it("ignores trailing slashes", () => {
    expect(resolveRoute("/guide/")).toEqual({
      kind: "doc",
      path: "/guide",
      page: DOC_PAGES["/guide"],
    })
    expect(resolveRoute("///")).toEqual({ kind: "download" })
  })

  it("reports an unknown path as not found", () => {
    expect(resolveRoute("/nope")).toEqual({ kind: "not-found" })
    expect(resolveRoute("/guide/extra")).toEqual({ kind: "not-found" })
  })

  it("does not mistake an inherited object key for a page", () => {
    expect(resolveRoute("/constructor")).toEqual({ kind: "not-found" })
    expect(resolveRoute("/__proto__")).toEqual({ kind: "not-found" })
    expect(resolveRoute("/toString")).toEqual({ kind: "not-found" })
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
        expect(resolveRoute(item.path).kind).toBe("doc")
      }
    }
  })
})

describe("bundled markdown", () => {
  it("has no internal link that leads nowhere", () => {
    for (const [path, page] of Object.entries(DOC_PAGES)) {
      const links = [...page.markdown.matchAll(/\]\((\/[^)\s]*)\)/g)].map((match) => match[1])
      for (const link of links) {
        expect(resolveRoute(link).kind, `${path} links to ${link}`).not.toBe("not-found")
      }
    }
  })
})
