import docsHowItWorksMd from "../content/how-it-works.md?raw"
import docsGuidesMd from "../content/guides.md?raw"
import docsIndexMd from "../content/index.md?raw"
import docsLimitsMd from "../content/limits.md?raw"
import docsSecurityMd from "../content/security-and-exit.md?raw"
import howItWorksMd from "../../web-wallet-desktop/HOW-IT-WORKS.md?raw"
import userGuideMd from "../../web-wallet-desktop/USER-GUIDE.md?raw"

export type DocPage = {
  /** Browser-tab title. */
  title: string
  /** Markdown source with repo-relative doc links rewritten to page routes. */
  markdown: string
  /** Where the page sits in the sidebar. Required, so no page can exist unlisted. */
  nav: { group: string; label: string }
}

export type Route =
  { kind: "download" } | { kind: "doc"; path: string; page: DocPage } | { kind: "not-found" }

export type NavItem = { path: string; group: string; label: string }
export type NavGroup = { group: string; items: NavItem[] }

const DOCS_PREFIX = "docs."
const DOWNLOAD_PREFIX = "download."

function isDocsHost(hostname: string): boolean {
  return hostname.startsWith(DOCS_PREFIX)
}

/** The docs' cross-references point at repo files; on the page they point at each other. */
function rewriteDocLinks(markdown: string): string {
  return markdown
    .replaceAll("(./USER-GUIDE.md)", "(/guide)")
    .replaceAll("(./HOW-IT-WORKS.md)", "(/how-it-works)")
}

/**
 * Every page the site serves, in sidebar order. Entries under /docs are product documentation
 * written in this package; /guide and /how-it-works are the desktop docs, bundled verbatim at
 * build time from their canonical home in packages/web-wallet-desktop/.
 */
export const DOC_PAGES: Record<string, DocPage> = {
  "/docs": {
    title: "zk.money documentation",
    markdown: docsIndexMd,
    nav: { group: "zk.money", label: "Start here" },
  },
  "/docs/how-it-works": {
    title: "How zk.money works",
    markdown: docsHowItWorksMd,
    nav: { group: "zk.money", label: "How it works" },
  },
  "/docs/guides": {
    title: "Using zk.money",
    markdown: docsGuidesMd,
    nav: { group: "zk.money", label: "Using zk.money" },
  },
  "/docs/limits": {
    title: "Limits and availability — zk.money",
    markdown: docsLimitsMd,
    nav: { group: "zk.money", label: "Limits and availability" },
  },
  "/docs/security-and-exit": {
    title: "Security and exit — zk.money",
    markdown: docsSecurityMd,
    nav: { group: "zk.money", label: "Security and exit" },
  },
  "/guide": {
    title: "zk.money Desktop — User guide",
    markdown: rewriteDocLinks(userGuideMd),
    nav: { group: "Desktop app", label: "User guide" },
  },
  "/how-it-works": {
    title: "zk.money Desktop — How it works",
    markdown: rewriteDocLinks(howItWorksMd),
    nav: { group: "Desktop app", label: "How the desktop app works" },
  },
}

/**
 * The site's whole route table. `vercel.json` hands every unmatched path to index.html, so this
 * function — not the CDN — decides what a path renders, and an unknown path says so. One deploy
 * serves an environment's download host and its docs host; the docs host puts the docs index at
 * its root.
 */
export function resolveRoute(pathname: string, hostname: string): Route {
  const requested = pathname.replace(/\/+$/, "") || "/"
  const path = requested === "/" && isDocsHost(hostname) ? "/docs" : requested
  if (path === "/") return { kind: "download" }
  if (!Object.hasOwn(DOC_PAGES, path)) return { kind: "not-found" }
  return { kind: "doc", path, page: DOC_PAGES[path] }
}

/** The download host beside a docs host: docs.zk.money and docs.staging.zk.money each have one. */
export function downloadPageHref(hostname: string): string {
  return isDocsHost(hostname)
    ? `https://${DOWNLOAD_PREFIX}${hostname.slice(DOCS_PREFIX.length)}/`
    : "/"
}

/** The sidebar, derived from the route table, so the two can never disagree. */
export function docNav(): NavGroup[] {
  const items: NavItem[] = Object.entries(DOC_PAGES).map(([path, page]) => ({
    path,
    group: page.nav.group,
    label: page.nav.label,
  }))
  return [...new Set(items.map((item) => item.group))].map((group) => ({
    group,
    items: items.filter((item) => item.group === group),
  }))
}
