import { DOC_PAGES, type DocPage } from "./docs"

/**
 * Search runs in the browser over the markdown the bundle already carries, so it needs no index,
 * no request and no library. The corpus is small enough that a scan per keystroke is free.
 */
export type SearchHit = {
  path: string
  label: string
  /** Text around the first match, with markdown syntax stripped. */
  snippet: string
}

/** The legal pages are counsel's text: they would answer "funds" and "account" before any doc. */
const SEARCHABLE_GROUP = (page: DocPage) => page.nav.group !== "Legal"

const MIN_QUERY = 2
const MAX_HITS = 8
const SNIPPET_PAD = 60

/** Rank: the page's own name, then a heading, then anywhere in the body. */
function rank(page: DocPage, needle: string): number | null {
  if (page.nav.label.toLowerCase().includes(needle)) return 0
  const headings = [...page.markdown.matchAll(/^#{1,3} (.+)$/gm)].map((m) => m[1].toLowerCase())
  if (headings.some((heading) => heading.includes(needle))) return 1
  return page.markdown.toLowerCase().includes(needle) ? 2 : null
}

/** Markdown reads as prose in a result: no link syntax, no backticks, no bullets, one line. */
function plain(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#*`>|_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function snippetAround(markdown: string, needle: string): string {
  const text = plain(markdown)
  const at = text.toLowerCase().indexOf(needle)
  if (at < 0) return text.slice(0, SNIPPET_PAD * 2)
  const start = Math.max(0, at - SNIPPET_PAD)
  const end = Math.min(text.length, at + needle.length + SNIPPET_PAD)
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`
}

export function searchDocs(query: string): SearchHit[] {
  const needle = query.trim().toLowerCase()
  if (needle.length < MIN_QUERY) return []
  return Object.entries(DOC_PAGES)
    .filter(([, page]) => SEARCHABLE_GROUP(page))
    .flatMap(([path, page]) => {
      const score = rank(page, needle)
      return score === null
        ? []
        : [
            {
              score,
              hit: { path, label: page.nav.label, snippet: snippetAround(page.markdown, needle) },
            },
          ]
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, MAX_HITS)
    .map((entry) => entry.hit)
}
