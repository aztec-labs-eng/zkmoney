/** One page of the docs: a markdown file in content/, served at its own route. */
export type DocPage = {
  /** The file in content/, without `.md`. Docusaurus calls this the doc id. */
  id: string
  /** The route the page is served at. */
  path: string
  /** Browser-tab title, in full. */
  title: string
  /** Where the page sits in the sidebar. Required, so no page can exist unlisted. */
  nav: { group: string; label: string }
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
    page("deposit", "Deposit", "Using zk.money"),
    page("receive-and-send", "Receive and send", "Using zk.money"),
    page("withdraw", "Withdraw", "Using zk.money"),
    page("savings", "Savings", "Using zk.money"),
    page("settings", "Settings", "Using zk.money"),
    page("limits", "Limits", "About the system"),
    page("trust-overview", "Trust", "About the system"),
    page("trust", "Services and risks", "About the system"),
    page("privacy", "Privacy", "About the system"),
    page("privacy-hygiene", "Maintaining privacy hygiene", "About the system"),
    page("exit", "Exiting zk.money", "About the system", "Exiting zk.money"),
    page("upgrades", "Upgrades", "About the system"),
    page("glossary", "Glossary", "About the system"),
    page("download", "Download the desktop app", "Run zk.money locally"),
    page("desktop", "How to run the desktop app", "Run zk.money locally"),
    page("how-it-works", "How the desktop app works", "Run zk.money locally"),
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

function page(id: string, label: string, group: string, title = `${label} — zk.money`): DocPage {
  return { id, path: `/docs/${id}`, title, nav: { group, label } }
}

/** A sidebar entry: a page by its doc id. */
export type NavItem = { id: string; label: string }
export type NavGroup = { group: string; items: NavItem[] }

/** The sidebar, derived from the page table: one group per `nav.group`, in table order. */
export function docNav(pages: DocPage[]): NavGroup[] {
  return [...new Set(pages.map((page) => page.nav.group))].map((group) => ({
    group,
    items: pages
      .filter((page) => page.nav.group === group)
      .map((page) => ({ id: page.id, label: page.nav.label })),
  }))
}
