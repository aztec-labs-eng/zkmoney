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
 *
 * The body is the same text a snippet is quoted from, so a page never answers for a word its
 * result cannot show.
 */
function rank(page: DocPage, body: string, terms: string[]): number | null {
  const has = (text: string) => terms.every((term) => text.includes(term))
  if (has(page.nav.label.toLowerCase())) return 0
  const headings = [...page.markdown.matchAll(/^#{1,3} (.+)$/gm)]
    .map((m) => m[1].replace(/<[^>]+>/g, ""))
    .join(" ")
  if (has(headings.toLowerCase())) return 1
  return has(body) ? 2 : null
}

/** A token no line can break, such as a sanctions-list URL, is quoted as far as it reads. */
const LONGEST_TOKEN = 32

/**
 * Markdown reads as prose in a result: no fences, no table rules, no link syntax, one line. What a
 * code block says is kept, so a command can be searched for; a link's URL is not, so a page cannot
 * answer for a word that only appears in one.
 */
function plain(markdown: string): string {
  return markdown
    .replace(/```[a-z]*\n?/g, " ")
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
function snippetAround(text: string, lower: string, terms: string[]): string {
  const found = terms
    .map((term) => ({ term, at: lower.indexOf(term) }))
    .filter((hit) => hit.at >= 0)
    .sort((a, b) => a.at - b.at)[0]
  if (!found) return text.slice(0, SNIPPET_PAD * 2)
  const start = Math.max(0, found.at - SNIPPET_PAD)
  const end = Math.min(text.length, found.at + found.term.length + SNIPPET_PAD)
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`
}

/** Cleaning a page costs more than searching it, and a page's text never changes after the build. */
const bodies = new Map<string, { text: string; lower: string }>()

function bodyOf(path: string, markdown: string): { text: string; lower: string } {
  let body = bodies.get(path)
  if (!body) {
    const text = plain(markdown)
    body = { text, lower: text.toLowerCase() }
    bodies.set(path, body)
  }
  return body
}

export function searchDocs(query: string): SearchHit[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.join("").length < MIN_QUERY) return []
  return Object.entries(DOC_PAGES)
    .filter(([, page]) => SEARCHABLE_GROUP(page))
    .flatMap(([path, page]) => {
      const body = bodyOf(path, page.markdown)
      const score = rank(page, body.lower, terms)
      return score === null
        ? []
        : [
            {
              score,
              hit: {
                path,
                label: page.nav.label,
                snippet: snippetAround(body.text, body.lower, terms),
              },
            },
          ]
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, MAX_HITS)
    .map((entry) => entry.hit)
}
