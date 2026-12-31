import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import sidebars from "../sidebars"
import { FAQ_DOC_FILE, faqVisible, writeFaqDoc } from "../src/content"
import { docNav, docPages, sectionNext } from "../src/docs"
import { showDrafts } from "../src/env"
import type { FaqEntry } from "../src/faq"

const CONTENT_DIR = fileURLToPath(new URL("../content", import.meta.url))
const STATIC_DIR = fileURLToPath(new URL("../static", import.meta.url))

/** The FAQ route and its sidebar entry exist only while this build renders at least one entry. */
const FAQ_LIVE = faqVisible(CONTENT_DIR, { showDrafts: showDrafts(process.env) })
const PAGES = docPages({ faq: FAQ_LIVE })

const EXPECTED_ROUTES = [
  "/docs",
  ...(FAQ_LIVE ? ["/docs/faq"] : []),
  "/docs/get-started",
  "/docs/passkeys",
  "/docs/passkey-troubleshooting",
  "/docs/deposit",
  "/docs/send-and-receive",
  "/docs/withdraw",
  "/docs/savings",
  "/docs/investments",
  "/docs/trust-overview",
  "/docs/trust",
  "/docs/privacy",
  "/docs/privacy-hygiene",
  "/docs/limits",
  "/docs/fees",
  "/docs/address-screening",
  "/docs/exit",
  "/docs/upgrades",
  "/docs/glossary",
  "/docs/desktop-app",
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
    labels: [
      "Get started",
      "Passkeys",
      "Passkey troubleshooting",
      "Deposit",
      "Send and receive",
      "Withdraw",
      "Savings",
      "Investments",
    ],
  },
  {
    group: "About the system",
    labels: [
      "Trust",
      "Services and risks",
      "Privacy",
      "Maintaining privacy hygiene",
      { section: "Limits and fees", labels: ["Limits", "Fees", "Address screening"] },
      "Exiting zk.money",
      "Upgrades",
      "Glossary",
    ],
  },
  {
    group: "Run zk.money locally",
    labels: [
      {
        section: "Desktop app",
        labels: ["What is the desktop app?", "Run the desktop app", "How the desktop app works"],
      },
      "How to run an enclave",
      "How to run a relayer",
      "zkmoney CLI",
    ],
  },
  { group: "Legal", labels: ["Privacy Policy", "Terms of Use"] },
]

const DRAFT: FaqEntry = { id: "a", status: "draft", question: "Draft?", answer: "Hidden." }
const PUBLISHED: FaqEntry = { id: "b", status: "published", question: "Live?", answer: "Shown." }

function markdownOf(id: string): string {
  return readFileSync(join(CONTENT_DIR, `${id}.md`), "utf8")
}

describe("the page table", () => {
  it("serves exactly the published routes, in order", () => {
    expect(PAGES.map((page) => page.path)).toEqual(EXPECTED_ROUTES)
  })

  it("titles every page", () => {
    for (const page of PAGES) expect(page.title.length).toBeGreaterThan(0)
  })

  it("lists every committed page in content/, and nothing else, so no page exists unlisted", () => {
    const files = readdirSync(CONTENT_DIR)
      .filter((name) => name.endsWith(".md") && name !== FAQ_DOC_FILE)
      .map((name) => name.slice(0, -".md".length))
    const ids = PAGES.map((page) => page.id).filter((id) => id !== "faq")
    expect(ids.sort()).toEqual(files.sort())
  })
})

describe("the FAQ page", () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  function contentWith(entries: FaqEntry[]): string {
    dir = mkdtempSync(join(tmpdir(), "faq-"))
    writeFileSync(join(dir, "faq.json"), JSON.stringify(entries))
    return dir
  }

  it("sits under Overview, right after the index, when it exists", () => {
    const pages = docPages({ faq: true })
    expect(pages[1]).toMatchObject({
      id: "faq",
      path: "/docs/faq",
      nav: { group: "Overview", label: "FAQ" },
    })
    expect(docPages({ faq: false }).map((page) => page.id)).not.toContain("faq")
  })

  it("is not written on a production build while no entry is published", () => {
    const content = contentWith([DRAFT])
    writeFileSync(join(content, FAQ_DOC_FILE), "stale")
    expect(writeFaqDoc(content, { showDrafts: false })).toBe(false)
    expect(existsSync(join(content, FAQ_DOC_FILE))).toBe(false)
  })

  it("renders only the published entries on a production build", () => {
    const content = contentWith([DRAFT, PUBLISHED])
    expect(writeFaqDoc(content, { showDrafts: false })).toBe(true)
    const md = readFileSync(join(content, FAQ_DOC_FILE), "utf8")
    expect(md).toContain("## Live?")
    expect(md).not.toContain("Draft?")
    expect(md).not.toContain("dlw-doc-draft")
  })

  it("renders drafts under a label on a preview build, even when every entry is a draft", () => {
    const content = contentWith([DRAFT])
    expect(writeFaqDoc(content, { showDrafts: true })).toBe(true)
    expect(readFileSync(join(content, FAQ_DOC_FILE), "utf8")).toContain(
      '## Draft? <span class="dlw-doc-draft">Draft</span>',
    )
  })
})

describe("the sidebar", () => {
  it("sends Next on a section's first page forward, not back to itself", () => {
    expect(Object.fromEntries(sectionNext(docPages({ faq: false })))).toEqual({
      "limits": "fees",
      "desktop-app": "desktop",
    })
  })

  const nav = docNav(PAGES)

  type Item = { label: string; items?: { label: string }[] }
  const labels = (items: Item[]) =>
    items.map(({ label, items }) =>
      items ? { section: label, labels: items.map((item) => item.label) } : label,
    )

  it("groups the pages in order", () => {
    expect(nav.map(({ group, items }) => ({ group, labels: labels(items) }))).toEqual(EXPECTED_NAV)
  })

  it("lists every page, because nav is not optional", () => {
    const ids = nav
      .flatMap((group) => group.items)
      .flatMap((item) => (item.type === "doc" ? [item.id] : item.items.map((child) => child.id)))
    expect(ids).toEqual(PAGES.map((page) => page.id))
  })

  it("is what sidebars.ts gives Docusaurus", () => {
    const categories = (sidebars.docs as { label: string; items: Item[] }[]).map(
      ({ label, items }) => ({ group: label, labels: labels(items) }),
    )
    expect(categories).toEqual(EXPECTED_NAV)
  })
})

describe("the markdown", () => {
  const pathsToIds = new Map(PAGES.map((page) => [page.path, page.id]))
  const anchorsOf = (markdown: string) =>
    [...markdown.matchAll(/<span id="([^"]+)"><\/span>/g)].map((match) => match[1])
  const committed = PAGES.filter((page) => page.id !== "faq")

  it("has no internal link that leads nowhere", () => {
    for (const page of committed) {
      for (const [, link] of markdownOf(page.id).matchAll(/\]\((\/[^)\s#]*)[^)\s]*\)/g)) {
        const doc = pathsToIds.has(link)
        const asset = existsSync(join(STATIC_DIR, link))
        expect(doc || asset, `${page.path} links to ${link}`).toBe(true)
      }
    }
  })

  it("names an anchor that the target page carries", () => {
    for (const page of committed) {
      const markdown = markdownOf(page.id)
      for (const [, path, fragment] of markdown.matchAll(/\]\((\/[^)\s#]*)?#([^)\s]+)\)/g)) {
        const target = path ? pathsToIds.get(path) : page.id
        expect(target, `${page.path} links to ${path ?? ""}#${fragment}`).toBeDefined()
        expect(
          anchorsOf(markdownOf(target!)),
          `${page.path} links to ${path ?? ""}#${fragment}`,
        ).toContain(fragment)
      }
    }
  })
})
