import { docPages } from "./docs"

// Identifier-free reading pings: no id, cookie or storage. They ride the wallet CDN's /svc/usage
// proxy. zkmoney-api forwards their closed values to PostHog and keeps a search's words.

const PROD_HOST = /^(docs|download)\.zk\.money$/

/** By host, not build target: a production build served anywhere else must not report as one. */
export function ingestUrl(hostname: string): string {
  const wallet = PROD_HOST.test(hostname)
    ? "https://wallet.zk.money"
    : "https://wallet.staging.zk.money"
  return `${wallet}/svc/usage/events`
}

/** The search plugin's page, and any path the site does not serve. */
const SEARCH_PAGE = "search"
const NOT_FOUND = "not_found"

const DOC_BY_PATH = new Map(docPages({ faq: true }).map((page) => [page.path, page.id]))

/** Every `doc` value a ping can carry: zkmoney-api's FORWARDED_PROPS `doc` enum. */
export const DOC_VALUES: readonly string[] = [...DOC_BY_PATH.values(), SEARCH_PAGE, NOT_FOUND]

/** The page a path shows, by its doc id. Null for `/`, which only redirects. */
export function docOf(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, "")
  if (path === "") return null
  if (path === "/search") return SEARCH_PAGE
  return DOC_BY_PATH.get(path) ?? NOT_FOUND
}

/** The depths a page view reports, as the percent of its article shown so far. */
export const DEPTH_MARKS = [25, 50, 75, 100] as const

/** The percent of an article above the viewport's bottom edge, from the article's box. */
export function shownPercent(top: number, height: number, viewportHeight: number): number {
  if (height <= 0) return 0
  return Math.min(100, Math.max(0, ((viewportHeight - top) / height) * 100))
}

/** The plugin puts a search's terms on the link of every result it lists. */
const SEARCH_RESULT_PARAM = "_highlight"

const MAX_SEARCH_WORDS = 6
const MAX_WORD_LENGTH = 24
/** Letters, as in "self-custodial", or a short name that ends in digits, as in "erc20". */
const WORD = /^(?:\p{L}+(?:['’-]\p{L}+)*|\p{L}{1,4}\d{1,4})$/u
const EDGE_PUNCTUATION = /^["'(]+|[?!.,;:"')]+$/g

/**
 * A search's text as stored: lowercase words, single spaces. Null unless it is one to six words,
 * each letters only or up to four letters then up to four digits. That refuses links, numbers,
 * addresses and hashes. A secret made of plain words still passes.
 */
export function searchWords(raw: string): string | null {
  const words = raw
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(EDGE_PUNCTUATION, ""))
    .filter(Boolean)
  const text = words.join(" ")
  if (text.length < 2 || words.length > MAX_SEARCH_WORDS) return null
  if (!words.every((word) => word.length <= MAX_WORD_LENGTH && WORD.test(word))) return null
  return text
}

export type DocsEvent = "docs_page_viewed" | "docs_page_depth" | "docs_searched"
export type Send = (event: DocsEvent, props: Record<string, string | boolean>) => void

/** Turns one page load's reading into pings. `hasResults` asks the site search about typed text. */
export function createTracker(send: Send, hasResults: (text: string) => Promise<boolean>) {
  let doc: string | null = null
  let marksSent = 0
  let pending = ""
  const searched = new Set<string>()

  function settleSearch() {
    const text = pending
    const words = searchWords(text)
    pending = ""
    if (!words || searched.has(words)) return
    searched.add(words)
    const props: Record<string, string | boolean> = { ...(doc && { doc }), query: words }
    // The site searched the text as typed, edge punctuation included.
    hasResults(text).then(
      (found) => send("docs_searched", { ...props, found }),
      () => send("docs_searched", props),
    )
  }

  return {
    /** The router showed `pathname` with the query `search`. `viaHistory`: by Back or Forward. */
    viewed(pathname: string, search: string, viaHistory = false) {
      const next = docOf(pathname)
      // The same page again is a jump to a heading or a new search term, not a page view.
      if (!next || next === doc) return
      settleSearch()
      // The last page counted, not the router's last location, which may never have rendered.
      const from = doc
      doc = next
      marksSent = 0
      // A result link also comes back on a reload, a shared link and a Back or Forward move.
      const fromSearch =
        from !== null && !viaHistory && new URLSearchParams(search).has(SEARCH_RESULT_PARAM)
      send("docs_page_viewed", {
        doc,
        ...(from && { from_doc: from }),
        ...(fromSearch && { from_search: true }),
      })
    },

    /** `percent` of the article of the page at `pathname` has been on screen. */
    shown(pathname: string, percent: number) {
      const current = docOf(pathname)
      // The address bar leads the page on screen while the next one loads, and the search and
      // not-found pages hold no article.
      if (!doc || current !== doc || current === SEARCH_PAGE || current === NOT_FOUND) return
      for (const mark of DEPTH_MARKS.slice(marksSent)) {
        if (percent < mark) break
        marksSent += 1
        send("docs_page_depth", { doc, depth: String(mark) })
      }
    },

    /** The text now in a search input. */
    typed(text: string) {
      pending = text
    },

    /** The search input has rested: its text counts as one search, once per page load. */
    settleSearch,
  }
}
