import { describe, expect, it } from "vitest"
import faqJson from "../content/faq.json?raw"
import { DOC_PAGES, buildDocPages, docNav, resolveRoute } from "../src/docs"
import { SHOW_DRAFTS } from "../src/env"
import { type FaqEntry, parseFaq, visibleFaq } from "../src/faq"

/** The FAQ route and its sidebar entry exist only while this build renders at least one entry. */
const FAQ_LIVE = visibleFaq(parseFaq(faqJson), { showDrafts: SHOW_DRAFTS }).length > 0

const EXPECTED_ROUTES = [
  "/docs",
  ...(FAQ_LIVE ? ["/docs/faq"] : []),
  "/docs/get-started",
  "/docs/deposit",
  "/docs/send-and-receive",
  "/docs/withdraw",
  "/docs/limits",
  "/docs/trust",
  "/docs/privacy",
  "/docs/exit",
  "/docs/glossary",
  "/docs/desktop",
  "/docs/how-it-works",
]

const EXPECTED_NAV = [
  { group: "Overview", labels: ["Overview", ...(FAQ_LIVE ? ["FAQ"] : [])] },
  {
    group: "Using zk.money",
    labels: ["Get started", "Deposit", "Receive and send", "Withdraw"],
  },
  {
    group: "About the system",
    labels: ["Limits and availability", "Trust model", "Privacy", "Exiting zk.money", "Glossary"],
  },
  {
    group: "Run zk.money locally",
    labels: ["Using the desktop app", "How the local app works"],
  },
]

const DRAFT: FaqEntry = { id: "a", status: "draft", question: "Draft?", answer: "Hidden." }
const PUBLISHED: FaqEntry = { id: "b", status: "published", question: "Live?", answer: "Shown." }

function labels(pages: Record<string, { nav: { label: string } }>): string[] {
  return Object.values(pages).map((page) => page.nav.label)
}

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

const PRODUCTION = { showDrafts: false }
const PREVIEW = { showDrafts: true }

describe("the FAQ route on a production build", () => {
  it("does not exist while no entry is published", () => {
    const pages = buildDocPages([DRAFT], PRODUCTION)
    expect(Object.keys(pages)).not.toContain("/docs/faq")
    expect(labels(pages)).not.toContain("FAQ")
  })

  it("appears under Overview, with a sidebar link, once an entry is published", () => {
    const pages = buildDocPages([DRAFT, PUBLISHED], PRODUCTION)
    const keys = Object.keys(pages)
    expect(keys.indexOf("/docs/faq")).toBe(keys.indexOf("/docs") + 1)
    expect(pages["/docs/faq"].nav.group).toBe(pages["/docs"].nav.group)
    expect(labels(pages)).toContain("FAQ")
  })

  it("renders only the published entries, with no draft label", () => {
    const md = buildDocPages([DRAFT, PUBLISHED], PRODUCTION)["/docs/faq"].markdown
    expect(md).toContain("## Live?")
    expect(md).not.toContain("Draft?")
    expect(md).not.toContain("Hidden.")
    expect(md).not.toContain("dlw-doc-draft")
  })
})

describe("the FAQ route on a preview build", () => {
  it("exists with a sidebar link while any entry exists, even all drafts", () => {
    const pages = buildDocPages([DRAFT], PREVIEW)
    expect(Object.keys(pages)).toContain("/docs/faq")
    expect(labels(pages)).toContain("FAQ")
  })

  it("renders drafts under a label and published entries without one", () => {
    const md = buildDocPages([DRAFT, PUBLISHED], PREVIEW)["/docs/faq"].markdown
    expect(md).toContain('## Draft? <span class="dlw-doc-draft">Draft</span>')
    expect(md).toContain("Hidden.")
    expect(md).toContain("## Live?\n")
  })

  it("does not exist when there are no entries at all", () => {
    expect(Object.keys(buildDocPages([], PREVIEW))).not.toContain("/docs/faq")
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
    expect(resolveRoute("/docs/desktop/")).toEqual({
      kind: "doc",
      path: "/docs/desktop",
      page: DOC_PAGES["/docs/desktop"],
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
