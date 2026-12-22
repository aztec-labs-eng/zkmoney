import { docPages } from "./docs"

const PROD_HOST = /^(docs|download)\.zk\.money$/

export function ingestUrl(hostname: string): string {
  const wallet = PROD_HOST.test(hostname)
    ? "https://wallet.zk.money"
    : "https://wallet.staging.zk.money"
  return `${wallet}/svc/usage/events`
}

const SEARCH_PAGE = "search"
const NOT_FOUND = "not_found"

const DOC_BY_PATH = new Map(docPages({ faq: true }).map((page) => [page.path, page.id]))

export const DOC_VALUES: readonly string[] = [...DOC_BY_PATH.values(), SEARCH_PAGE, NOT_FOUND]

export function docOf(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, "")
  if (path === "") return null
  if (path === "/search") return SEARCH_PAGE
  return DOC_BY_PATH.get(path) ?? NOT_FOUND
}

export const DEPTH_MARKS = [25, 50, 75, 100] as const

export function shownPercent(top: number, height: number, viewportHeight: number): number {
  if (height <= 0) return 0
  return Math.min(100, Math.max(0, ((viewportHeight - top) / height) * 100))
}

const SEARCH_RESULT_PARAM = "_highlight"

const MAX_SEARCH_WORDS = 6
const MAX_WORD_LENGTH = 24
const WORD = /^(?:\p{L}+(?:['’-]\p{L}+)*|\p{L}{1,4}\d{1,4})$/u
const EDGE_PUNCTUATION = /^["'(]+|[?!.,;:"')]+$/g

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
    hasResults(text).then(
      (found) => send("docs_searched", { ...props, found }),
      () => send("docs_searched", props),
    )
  }

  return {
    viewed(pathname: string, search: string, viaHistory = false) {
      const next = docOf(pathname)
      if (!next || next === doc) return
      settleSearch()
      const from = doc
      doc = next
      marksSent = 0
      const fromSearch =
        from !== null && !viaHistory && new URLSearchParams(search).has(SEARCH_RESULT_PARAM)
      send("docs_page_viewed", {
        doc,
        ...(from && { from_doc: from }),
        ...(fromSearch && { from_search: true }),
      })
    },

    shown(pathname: string, percent: number) {
      const current = docOf(pathname)
      if (!doc || current !== doc || current === SEARCH_PAGE || current === NOT_FOUND) return
      for (const mark of DEPTH_MARKS.slice(marksSent)) {
        if (percent < mark) break
        marksSent += 1
        send("docs_page_depth", { doc, depth: String(mark) })
      }
    },

    typed(text: string) {
      pending = text
    },

    settleSearch,
  }
}
