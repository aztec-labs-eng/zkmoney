import docsCliMd from "../../content/run-locally/cli.md?raw"
import docsDepositMd from "../../content/using/deposit.md?raw"
import docsDesktopMd from "../../content/run-locally/desktop.md?raw"
import docsFaqJson from "../../content/faq.json?raw"
import docsGetStartedMd from "../../content/using/get-started.md?raw"
import docsGlossaryMd from "../../content/about/glossary.md?raw"
import docsHowItWorksMd from "../../content/run-locally/how-it-works.md?raw"
import docsIndexMd from "../../content/index.md?raw"
import docsLimitsMd from "../../content/about/limits.md?raw"
import docsPasskeysMd from "../../content/about/passkeys.md?raw"
import docsPrivacyMd from "../../content/about/privacy.md?raw"
import docsPrivacyPolicyMd from "../../content/legal/privacy-policy.md?raw"
import docsReceiveAndSendMd from "../../content/using/receive-and-send.md?raw"
import docsRunAnEnclaveMd from "../../content/run-locally/run-an-enclave.md?raw"
import docsRunARelayerMd from "../../content/run-locally/run-a-relayer.md?raw"
import docsSavingsMd from "../../content/using/savings.md?raw"
import docsSettingsMd from "../../content/using/settings.md?raw"
import docsTermsMd from "../../content/legal/terms.md?raw"
import docsTrustMd from "../../content/about/trust.md?raw"
import docsExitMd from "../../content/about/exit.md?raw"
import docsWithdrawMd from "../../content/using/withdraw.md?raw"
import { SHOW_DRAFTS } from "../env"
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
  { kind: "download" } | { kind: "doc"; path: string; page: DocPage } | { kind: "not-found" }

export type NavItem = {
  path: string
  group: string
  label: string
  /** Leaves the docs: the download page is served from its own host, and has no sidebar. */
  external?: true
}
export type NavGroup = { group: string; items: NavItem[] }

/**
 * Every page the site serves, in sidebar order. Every entry is product documentation written in
 * this package; content/ is the only source.
 *
 * The FAQ is structured entries in content/faq.json, rendered to markdown by src/docs/faq.ts. Its route
 * exists only while at least one entry renders — every entry on a preview build, `published` ones
 * otherwise. With none, the page is not-found and the sidebar has no link, which keeps the rule
 * that no page can exist unlisted.
 */
export function buildDocPages(faq: FaqEntry[], faqOptions: FaqRenderOptions): Record<string, DocPage> {
  return {
    "/docs": {
      title: "zk.money documentation",
      markdown: docsIndexMd,
      nav: { group: "Overview", label: "Overview" },
    },
    ...(visibleFaq(faq, faqOptions).length > 0
      ? {
          "/docs/faq": {
            title: "FAQ — zk.money",
            markdown: faqMarkdown(faq, faqOptions),
            nav: { group: "Overview", label: "FAQ" },
          },
        }
      : {}),
    "/docs/get-started": {
      title: "Get started — zk.money",
      markdown: docsGetStartedMd,
      nav: { group: "Using zk.money", label: "Get started" },
    },
    "/docs/deposit": {
      title: "Deposit — zk.money",
      markdown: docsDepositMd,
      nav: { group: "Using zk.money", label: "Deposit" },
    },
    "/docs/receive-and-send": {
      title: "Receive and send — zk.money",
      markdown: docsReceiveAndSendMd,
      nav: { group: "Using zk.money", label: "Receive and send" },
    },
    "/docs/withdraw": {
      title: "Withdraw — zk.money",
      markdown: docsWithdrawMd,
      nav: { group: "Using zk.money", label: "Withdraw" },
    },
    "/docs/savings": {
      title: "Savings — zk.money",
      markdown: docsSavingsMd,
      nav: { group: "Using zk.money", label: "Savings" },
    },
    "/docs/settings": {
      title: "Settings — zk.money",
      markdown: docsSettingsMd,
      nav: { group: "Using zk.money", label: "Settings" },
    },
    "/docs/limits": {
      title: "Limits — zk.money",
      markdown: docsLimitsMd,
      nav: { group: "About the system", label: "Limits" },
    },
    "/docs/trust": {
      title: "Trust model — zk.money",
      markdown: docsTrustMd,
      nav: { group: "About the system", label: "Trust model" },
    },
    "/docs/passkeys": {
      title: "Passkeys — zk.money",
      markdown: docsPasskeysMd,
      nav: { group: "About the system", label: "Passkeys" },
    },
    "/docs/privacy": {
      title: "Privacy — zk.money",
      markdown: docsPrivacyMd,
      nav: { group: "About the system", label: "Privacy" },
    },
    "/docs/exit": {
      title: "Exiting zk.money",
      markdown: docsExitMd,
      nav: { group: "About the system", label: "Exiting zk.money" },
    },
    "/docs/glossary": {
      title: "Glossary — zk.money",
      markdown: docsGlossaryMd,
      nav: { group: "About the system", label: "Glossary" },
    },
    "/docs/desktop": {
      title: "How to run the desktop app — zk.money",
      markdown: docsDesktopMd,
      nav: { group: "Run zk.money locally", label: "How to run the desktop app" },
    },
    "/docs/how-it-works": {
      title: "How the desktop app works — zk.money",
      markdown: docsHowItWorksMd,
      nav: { group: "Run zk.money locally", label: "How the desktop app works" },
    },
    "/docs/run-an-enclave": {
      title: "How to run an enclave — zk.money",
      markdown: docsRunAnEnclaveMd,
      nav: { group: "Run zk.money locally", label: "How to run an enclave" },
    },
    "/docs/run-a-relayer": {
      title: "How to run a relayer — zk.money",
      markdown: docsRunARelayerMd,
      nav: { group: "Run zk.money locally", label: "How to run a relayer" },
    },
    "/docs/cli": {
      title: "zkmoney CLI — zk.money",
      markdown: docsCliMd,
      nav: { group: "Run zk.money locally", label: "zkmoney CLI" },
    },
    // Top level, not under /docs: the Privacy Policy's own text sends readers to
    // docs.zk.money/terms, and a later move to zk.money/terms needs no path change.
    "/privacy-policy": {
      title: "Privacy Policy — zk.money",
      markdown: docsPrivacyPolicyMd,
      nav: { group: "Legal", label: "Privacy Policy" },
    },
    "/terms": {
      title: "Terms of Use — zk.money",
      markdown: docsTermsMd,
      nav: { group: "Legal", label: "Terms of Use" },
    },
  }
}

const DOCS_PREFIX = "docs."
const DOWNLOAD_PREFIX = "download."

function isDocsHost(hostname: string): boolean {
  return hostname.startsWith(DOCS_PREFIX)
}

/** The browser's hostname; empty under the prerender, which has no location. */
export function currentHostname(): string {
  return globalThis.location?.hostname ?? ""
}

export const DOC_PAGES: Record<string, DocPage> = buildDocPages(parseFaq(docsFaqJson), {
  showDrafts: SHOW_DRAFTS,
})

/**
 * The site's whole route table. `vercel.json` hands every unmatched path to not-found.html, so this
 * function — not the CDN — decides what a path renders, and an unknown path says so. One deploy
 * serves an environment's download host and its docs host; the docs host puts the docs index at
 * its root.
 */
export function resolveRoute(pathname: string, hostname: string): Route {
  // A fragment names a place inside a page, so it never takes part in choosing one.
  const requested = pathname.replace(/#.*$/, "").replace(/\/+$/, "") || "/"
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

/** The group the download page joins: it is the first thing you do to run zk.money yourself. */
const DOWNLOAD_NAV_GROUP = "Run zk.money locally"

/**
 * The sidebar, derived from the route table, so the two can never disagree — plus the download
 * page, which is a page of this deploy served from the other host rather than a docs route.
 */
export function docNav(hostname: string): NavGroup[] {
  const items: NavItem[] = Object.entries(DOC_PAGES).map(([path, page]) => ({
    path,
    group: page.nav.group,
    label: page.nav.label,
  }))
  // First in its group, and only there: the group's position comes from the pages around it.
  const at = items.findIndex((item) => item.group === DOWNLOAD_NAV_GROUP)
  items.splice(at < 0 ? items.length : at, 0, {
    path: downloadPageHref(hostname),
    group: DOWNLOAD_NAV_GROUP,
    label: "Download the desktop app",
    external: true,
  })
  return [...new Set(items.map((item) => item.group))].map((group) => ({
    group,
    items: items.filter((item) => item.group === group),
  }))
}
