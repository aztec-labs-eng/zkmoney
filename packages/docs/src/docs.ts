import type { BuildTarget } from "./buildTarget"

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

/** The sidebar group the "Download the desktop app" link opens. */
export const DOWNLOAD_NAV_GROUP = "Run zk.money locally"
export const DOWNLOAD_NAV_LABEL = "Download the desktop app"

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
    page("deposit", "Deposit", "Using zk.money"),
    page("receive-and-send", "Receive and send", "Using zk.money"),
    page("withdraw", "Withdraw", "Using zk.money"),
    page("savings", "Savings", "Using zk.money"),
    page("settings", "Settings", "Using zk.money"),
    page("limits", "Limits", "About the system"),
    page("trust", "Trust model", "About the system"),
    page("passkeys", "Passkeys", "About the system"),
    page("privacy", "Privacy", "About the system"),
    page("exit", "Exiting zk.money", "About the system", "Exiting zk.money"),
    page("glossary", "Glossary", "About the system"),
    page("desktop", "How to run the desktop app", DOWNLOAD_NAV_GROUP),
    page("how-it-works", "How the desktop app works", DOWNLOAD_NAV_GROUP),
    page("run-an-enclave", "How to run an enclave", DOWNLOAD_NAV_GROUP),
    page("cli", "zkmoney CLI", DOWNLOAD_NAV_GROUP),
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

/** A sidebar entry: a page by its doc id, or the link that leaves for the download host. */
export type NavItem =
  | { kind: "doc"; id: string; label: string }
  | { kind: "link"; href: string; label: string }
export type NavGroup = { group: string; items: NavItem[] }

/**
 * The sidebar, derived from the page table. The download page is served from its own host, so its
 * entry is a link that leaves the docs, first in its group.
 */
export function docNav(pages: DocPage[], downloadHref: string): NavGroup[] {
  const items: (NavItem & { group: string })[] = pages.map((p) => ({
    kind: "doc",
    id: p.id,
    label: p.nav.label,
    group: p.nav.group,
  }))
  const at = items.findIndex((item) => item.group === DOWNLOAD_NAV_GROUP)
  items.splice(at < 0 ? items.length : at, 0, {
    kind: "link",
    href: downloadHref,
    label: DOWNLOAD_NAV_LABEL,
    group: DOWNLOAD_NAV_GROUP,
  })
  return [...new Set(items.map((item) => item.group))].map((group) => ({
    group,
    items: items.filter((item) => item.group === group).map(({ group: _, ...item }) => item),
  }))
}

/**
 * The download host of the environment a build is for. One deploy serves an environment's download
 * and docs hosts, so a preview build, served from one origin, links its own root.
 */
export function downloadPageHref(target: BuildTarget): string {
  if (target === "production") return "https://download.zk.money/"
  if (target === "staging") return "https://download.staging.zk.money/"
  return "/"
}
