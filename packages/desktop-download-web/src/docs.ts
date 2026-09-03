import docsDepositMd from "../content/deposit.md?raw"
import docsFaqJson from "../content/faq.json?raw"
import docsGetStartedMd from "../content/get-started.md?raw"
import docsGlossaryMd from "../content/glossary.md?raw"
import docsIndexMd from "../content/index.md?raw"
import docsLimitsMd from "../content/limits.md?raw"
import docsSendAndReceiveMd from "../content/send-and-receive.md?raw"
import docsTrustAndExitMd from "../content/trust-and-exit.md?raw"
import docsWithdrawMd from "../content/withdraw.md?raw"
import howItWorksMd from "../../web-wallet-desktop/HOW-IT-WORKS.md?raw"
import userGuideMd from "../../web-wallet-desktop/USER-GUIDE.md?raw"
import { SHOW_DRAFTS } from "./env"
import { type FaqEntry, type FaqRenderOptions, faqMarkdown, parseFaq, visibleFaq } from "./faq"

export type DocPage = {
  /** Browser-tab title. */
  title: string
  /** Markdown source with repo-relative doc links rewritten to page routes. */
  markdown: string
  /** Where the page sits in the sidebar. Required, so no page can exist unlisted. */
  nav: { group: string; label: string }
}

export type Route =
  | { kind: "download" }
  | { kind: "doc"; path: string; page: DocPage }
  | { kind: "not-found" }

export type NavItem = { path: string; group: string; label: string }
export type NavGroup = { group: string; items: NavItem[] }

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
 *
 * The FAQ is structured entries in content/faq.json, rendered to markdown by src/faq.ts. Its route
 * exists only while at least one entry renders — every entry on a preview build, `published` ones
 * otherwise. With none, the page is not-found and the sidebar has no link, which keeps the rule
 * that no page can exist unlisted.
 */
export function buildDocPages(faq: FaqEntry[], faqOptions: FaqRenderOptions): Record<string, DocPage> {
  return {
    "/docs": {
      title: "zk.money documentation",
      markdown: docsIndexMd,
      nav: { group: "zk.money", label: "Overview" },
    },
    "/docs/get-started": {
      title: "Get started — zk.money",
      markdown: docsGetStartedMd,
      nav: { group: "zk.money", label: "Get started" },
    },
    "/docs/deposit": {
      title: "Put money in — zk.money",
      markdown: docsDepositMd,
      nav: { group: "zk.money", label: "Put money in" },
    },
    "/docs/send-and-receive": {
      title: "Send and receive money — zk.money",
      markdown: docsSendAndReceiveMd,
      nav: { group: "zk.money", label: "Send and receive money" },
    },
    "/docs/withdraw": {
      title: "Take money out — zk.money",
      markdown: docsWithdrawMd,
      nav: { group: "zk.money", label: "Take money out" },
    },
    "/docs/limits": {
      title: "Limits and availability — zk.money",
      markdown: docsLimitsMd,
      nav: { group: "zk.money", label: "Limits and availability" },
    },
    "/docs/trust-and-exit": {
      title: "Trust and exit — zk.money",
      markdown: docsTrustAndExitMd,
      nav: { group: "zk.money", label: "Trust and exit" },
    },
    "/docs/glossary": {
      title: "Glossary — zk.money",
      markdown: docsGlossaryMd,
      nav: { group: "zk.money", label: "Glossary" },
    },
    ...(visibleFaq(faq, faqOptions).length > 0
      ? {
          "/docs/faq": {
            title: "FAQ — zk.money",
            markdown: faqMarkdown(faq, faqOptions),
            nav: { group: "zk.money", label: "FAQ" },
          },
        }
      : {}),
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
}

export const DOC_PAGES: Record<string, DocPage> = buildDocPages(parseFaq(docsFaqJson), {
  showDrafts: SHOW_DRAFTS,
})

/**
 * The site's whole route table. `vercel.json` hands every unmatched path to index.html, so this
 * function — not the CDN — decides what a path renders, and an unknown path says so.
 */
export function resolveRoute(pathname: string): Route {
  const path = pathname.replace(/\/+$/, "") || "/"
  if (path === "/") return { kind: "download" }
  if (!Object.hasOwn(DOC_PAGES, path)) return { kind: "not-found" }
  return { kind: "doc", path, page: DOC_PAGES[path] }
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
