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

/**
 * Rank: the page's own name, then its headings, then the body. Every word of the query has to
 * appear, in any order — "deposit fee" finds the page carrying both, whichever comes first.
 */
function rank(page: DocPage, terms: string[]): number | null {
  const has = (text: string) => terms.every((term) => text.includes(term))
  if (has(page.nav.label.toLowerCase())) return 0
  const headings = [...page.markdown.matchAll(/^#{1,3} (.+)$/gm)].map((m) => m[1]).join(" ")
  if (has(headings.toLowerCase())) return 1
  return has(page.markdown.toLowerCase()) ? 2 : null
}

/** A token no line can break, such as a sanctions-list URL, is quoted as far as it reads. */
const LONGEST_TOKEN = 32

/** Markdown reads as prose in a result: no code blocks, no table rules, no link syntax, one line. */
function plain(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .split("\n")
    .filter((line) => !/^[\s|:-]+$/.test(line))
    .join(" ")
    .replace(/[#*`>|]/g, "")
    .replace(/\s+/g, " ")
    .split(" ")
    .map((token) => (token.length > LONGEST_TOKEN ? `${token.slice(0, LONGEST_TOKEN)}…` : token))
    .join(" ")
    .trim()
}

/** Quoted around the first query word the prose actually carries. */
function snippetAround(markdown: string, terms: string[]): string {
  const text = plain(markdown)
  const lower = text.toLowerCase()
  const found = terms
    .map((term) => ({ term, at: lower.indexOf(term) }))
    .filter((hit) => hit.at >= 0)
    .sort((a, b) => a.at - b.at)[0]
  if (!found) return text.slice(0, SNIPPET_PAD * 2)
  const start = Math.max(0, found.at - SNIPPET_PAD)
  const end = Math.min(text.length, found.at + found.term.length + SNIPPET_PAD)
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`
}

export function searchDocs(query: string): SearchHit[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.join("").length < MIN_QUERY) return []
  return Object.entries(DOC_PAGES)
    .filter(([, page]) => SEARCHABLE_GROUP(page))
    .flatMap(([path, page]) => {
      const score = rank(page, terms)
      return score === null
        ? []
        : [
            {
              score,
              hit: { path, label: page.nav.label, snippet: snippetAround(page.markdown, terms) },
            },
          ]
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, MAX_HITS)
    .map((entry) => entry.hit)
}
