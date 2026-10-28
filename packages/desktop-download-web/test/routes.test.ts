import { describe, expect, it } from "vitest"
import faqJson from "../content/faq.json?raw"
import {
  DOC_PAGES,
  buildDocPages,
  currentHostname,
  docNav,
  downloadPageHref,
  resolveRoute,
} from "../src/docs/docs"
import { SHOW_DRAFTS } from "../src/env"
import { type FaqEntry, parseFaq, visibleFaq } from "../src/docs/faq"

/** The FAQ route and its sidebar entry exist only while this build renders at least one entry. */
const FAQ_LIVE = visibleFaq(parseFaq(faqJson), { showDrafts: SHOW_DRAFTS }).length > 0

const DOWNLOAD_HOST = "download.zk.money"
const DOCS_HOST = "docs.zk.money"

const ENVIRONMENTS = [
  { download: DOWNLOAD_HOST, docs: DOCS_HOST },
  { download: "download.staging.zk.money", docs: "docs.staging.zk.money" },
]

const EXPECTED_ROUTES = [
  "/docs",
  ...(FAQ_LIVE ? ["/docs/faq"] : []),
  "/docs/get-started",
  "/docs/deposit",
  "/docs/receive-and-send",
  "/docs/withdraw",
  "/docs/savings",
  "/docs/settings",
  "/docs/limits",
  "/docs/trust",
  "/docs/passkeys",
  "/docs/privacy",
  "/docs/exit",
  "/docs/glossary",
  "/docs/desktop",
  "/docs/how-it-works",
  "/docs/run-an-enclave",
  "/docs/run-a-relayer",
  "/docs/cli",
  "/privacy-policy",
  "/terms",
]

const EXPECTED_NAV = [
  { group: "Overview", labels: ["Overview", ...(FAQ_LIVE ? ["FAQ"] : [])] },
  {
    group: "Using zk.money",
    labels: ["Get started", "Deposit", "Receive and send", "Withdraw", "Savings", "Settings"],
  },
  {
    group: "About the system",
    labels: ["Limits", "Trust model", "Passkeys", "Privacy", "Exiting zk.money", "Glossary"],
  },
  {
    group: "Run zk.money locally",
    labels: [
      "Download the desktop app",
      "How to run the desktop app",
      "How the desktop app works",
      "How to run an enclave",
      "How to run a relayer",
      "zkmoney CLI",
    ],
  },
  { group: "Legal", labels: ["Privacy Policy", "Terms of Use"] },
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
    expect(resolveRoute("/docs/desktop/", DOWNLOAD_HOST)).toEqual({
      kind: "doc",
      path: "/docs/desktop",
      page: DOC_PAGES["/docs/desktop"],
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
      docNav(DOCS_HOST).map((group) => ({
        group: group.group,
        labels: group.items.map((i) => i.label),
      })),
    ).toEqual(EXPECTED_NAV)
  })

  it("lists every page, because nav is not optional", () => {
    const listed = docNav(DOCS_HOST)
      .flatMap((group) => group.items)
      .filter((item) => !item.external)
      .map((item) => item.path)
    expect(listed.sort()).toEqual([...EXPECTED_ROUTES].sort())
  })

  it("resolves every path it lists but the one that leaves", () => {
    for (const group of docNav(DOCS_HOST)) {
      for (const item of group.items) {
        if (item.external) continue
        expect(resolveRoute(item.path, DOCS_HOST).kind).toBe("doc")
      }
    }
  })

  it("sends the download item to the download host of the environment it is read on", () => {
    for (const environment of ENVIRONMENTS) {
      const item = docNav(environment.docs)
        .flatMap((group) => group.items)
        .find((entry) => entry.external)
      expect(item?.path).toBe(`https://${environment.download}/`)
    }
  })
})

describe("bundled markdown", () => {
  const internalLinks = (markdown: string) =>
    [...markdown.matchAll(/\]\((\/[^)\s]*)\)/g)].map((match) => match[1])

  it("has no internal link that leads nowhere", () => {
    for (const [path, page] of Object.entries(DOC_PAGES)) {
      for (const link of internalLinks(page.markdown)) {
        expect(resolveRoute(link, DOCS_HOST).kind, `${path} links to ${link}`).not.toBe("not-found")
      }
    }
  })

  it("names an anchor that the target page carries", () => {
    for (const [path, page] of Object.entries(DOC_PAGES)) {
      for (const link of internalLinks(page.markdown)) {
        const fragment = link.split("#")[1]
        if (!fragment) continue
        const target = resolveRoute(link, DOCS_HOST)
        expect(target.kind, `${path} links to ${link}`).toBe("doc")
        const anchors = [
          ...(target as { page: { markdown: string } }).page.markdown.matchAll(
            /<span id="([^"]+)"><\/span>/g,
          ),
        ].map((match) => match[1])
        expect(anchors, `${path} links to ${link}`).toContain(fragment)
      }
    }
  })
})

describe("currentHostname", () => {
  it("is empty where there is no location, as under the prerender", () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, "location")
    Object.defineProperty(globalThis, "location", { value: undefined, configurable: true })
    try {
      expect(currentHostname()).toBe("")
      expect(downloadPageHref(currentHostname())).toBe("/")
    } finally {
      if (saved) Object.defineProperty(globalThis, "location", saved)
      else delete (globalThis as { location?: unknown }).location
    }
  })
})
