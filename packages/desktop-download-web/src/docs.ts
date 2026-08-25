import howItWorksMd from "../../web-wallet-desktop/HOW-IT-WORKS.md?raw"
import userGuideMd from "../../web-wallet-desktop/USER-GUIDE.md?raw"

export type DocPage = {
  /** Browser-tab title. */
  title: string
  /** Markdown source with repo-relative doc links rewritten to page routes. */
  markdown: string
}

export type Route =
  | { kind: "download" }
  | { kind: "doc"; path: string; page: DocPage }
  | { kind: "not-found" }

/** The docs' cross-references point at repo files; on the page they point at each other. */
function rewriteDocLinks(markdown: string): string {
  return markdown
    .replaceAll("(./USER-GUIDE.md)", "(/guide)")
    .replaceAll("(./HOW-IT-WORKS.md)", "(/how-it-works)")
}

/**
 * The desktop user docs, bundled verbatim at build time from their canonical home in
 * packages/web-wallet-desktop/ — edits there ship on the next page deploy (the deploy workflow's
 * path filter includes both files).
 */
export const DOC_PAGES: Record<string, DocPage> = {
  "/guide": {
    title: "zk.money Desktop — User guide",
    markdown: rewriteDocLinks(userGuideMd),
  },
  "/how-it-works": {
    title: "zk.money Desktop — How it works",
    markdown: rewriteDocLinks(howItWorksMd),
  },
}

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
