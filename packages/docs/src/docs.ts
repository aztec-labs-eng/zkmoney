/** One page of the docs: a markdown file in content/, served at its own route. */
export type DocPage = {
  /** The file in content/, without `.md`. Docusaurus calls this the doc id. */
  id: string
  /** The route the page is served at. */
  path: string
  /** Browser-tab title, in full. */
  title: string
  /** Where the page sits in the sidebar. Required, so no page can exist unlisted. */
  nav: { group: string; label: string; section?: string }
}

/** The FAQ's doc id. Its markdown is written from content/faq.json at build time (src/content.ts). */
export const FAQ_DOC_ID = "faq"

/**
 * Every page the site serves, in sidebar order. content/ is the only source of prose; this table
 * gives each file its route, its title and its sidebar entry, and docusaurus.config.ts and
 * sidebars.ts read it, so there is one list.
 *
 * The FAQ exists only while at least one entry renders: every entry on a preview build, `published`
 * ones otherwise (src/faq.ts). With none, it has no route and no sidebar link.
 */
export function docPages({ faq }: { faq: boolean }): DocPage[] {
  return [
    {
      id: "index",
      path: "/docs",
      title: "zk.money documentation",
      nav: { group: "Overview", label: "Overview" },
    },
    ...(faq
      ? [
          {
            id: FAQ_DOC_ID,
            path: "/docs/faq",
            title: "FAQ — zk.money",
            nav: { group: "Overview", label: "FAQ" },
          },
        ]
      : []),
    page("get-started", "Get started", "Using zk.money"),
    page("passkeys", "Passkeys", "Using zk.money"),
    page("passkey-troubleshooting", "Passkey troubleshooting", "Using zk.money"),
    page("deposit", "Deposit", "Using zk.money"),
    page("send-and-receive", "Send and receive", "Using zk.money"),
    page("withdraw", "Withdraw", "Using zk.money"),
    page("savings", "Savings", "Using zk.money"),
    page("investments", "Investments", "Using zk.money"),
    page("trust-overview", "Trust", "About the system"),
    page("trust", "Services and risks", "About the system"),
    page("privacy", "Privacy", "About the system"),
    page("privacy-hygiene", "Maintaining privacy hygiene", "About the system"),
    page("limits", "Limits", "About the system", { section: "Limits and fees" }),
    page("fees", "Fees", "About the system", { section: "Limits and fees" }),
    page("address-screening", "Address screening", "About the system", {
      section: "Limits and fees",
    }),
    page("exit", "Exiting zk.money", "About the system", { title: "Exiting zk.money" }),
    page("upgrades", "Upgrades", "About the system"),
    page("glossary", "Glossary", "About the system"),
    desktopPage("desktop-app", "What is the desktop app?"),
    desktopPage("desktop", "Run the desktop app"),
    desktopPage("how-it-works", "How the desktop app works"),
    page("run-an-enclave", "How to run an enclave", "Run zk.money locally"),
    page("run-a-relayer", "How to run a relayer", "Run zk.money locally"),
    page("cli", "zkmoney CLI", "Run zk.money locally"),
    // Top level, not under /docs: the Privacy Policy's own text sends readers to
    // docs.zk.money/terms, and a later move to zk.money/terms needs no path change.
    {
      id: "privacy-policy",
      path: "/privacy-policy",
      title: "Privacy Policy — zk.money",
      nav: { group: "Legal", label: "Privacy Policy" },
    },
    {
      id: "terms",
      path: "/terms",
      title: "Terms of Use — zk.money",
      nav: { group: "Legal", label: "Terms of Use" },
    },
  ]
}

function page(
  id: string,
  label: string,
  group: string,
  { title = `${label} — zk.money`, section }: { title?: string; section?: string } = {},
): DocPage {
  return { id, path: `/docs/${id}`, title, nav: { group, label, section } }
}

function desktopPage(id: string, label: string): DocPage {
  return page(id, label, "Run zk.money locally", { section: "Desktop app" })
}

/** Where a page's markdown is served: its route plus `.md`. */
export const markdownPath = (page: DocPage): string => `${page.path}.md`

/**
 * A section heading opens the section's first page, so Docusaurus lists that page twice in the page
 * order and its Next link points to itself. Maps each such page to the page that follows it.
 */
export function sectionNext(pages: DocPage[]): Map<string, string> {
  return new Map(
    pages.flatMap((page, i) => {
      const { section } = page.nav
      const next = pages[i + 1]
      const opensSection = section && pages[i - 1]?.nav.section !== section
      return opensSection && next?.nav.section === section ? [[page.id, next.id] as const] : []
    }),
  )
}

/** A sidebar entry: a page by its doc id. */
export type NavItem = { type: "doc"; id: string; label: string }
/** A sidebar section. Its heading opens its first page. */
type NavSection = {
  type: "category"
  label: string
  collapsible: false
  link: { type: "doc"; id: string }
  items: NavItem[]
}
export type NavGroup = { group: string; items: (NavItem | NavSection)[] }

/** The sidebar, derived from the page table: one group per `nav.group`, in table order. */
export function docNav(pages: DocPage[]): NavGroup[] {
  const groups = new Map<string, NavGroup>()
  for (const { id, nav } of pages) {
    const { group, label, section } = nav
    const category = groups.get(group) ?? { group, items: [] }
    groups.set(group, category)
    const { items } = category
    const item: NavItem = { type: "doc", id, label }
    const last = items.at(-1)
    if (!section) items.push(item)
    else if (last?.type === "category" && last.label === section) last.items.push(item)
    else
      items.push({
        type: "category",
        label: section,
        collapsible: false,
        link: { type: "doc", id },
        items: [item],
      })
  }
  return [...groups.values()]
}
