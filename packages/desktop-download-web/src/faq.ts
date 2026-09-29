/**
 * The FAQ is structured content: a list of question/answer entries in content/faq.json rather
 * than a markdown file. Adding, removing or reordering a question is an edit to one entry. The
 * list is rendered to markdown here so the page goes through the same pipeline, sidebar and link
 * check as every other doc.
 */
export type FaqStatus = "draft" | "published"
export const FAQ_STATUSES: readonly FaqStatus[] = ["draft", "published"]

export type FaqEntry = {
  /** Stable key for the entry, kebab-case. Never shown; exists so an edit can name the entry. */
  id: string
  /**
   * Editorial state. `draft` is copy that has not had its final sign-off; `published` has. A
   * hosted build renders `published` only, and the page and its sidebar link exist only while
   * something renders. Local development can render drafts under a label.
   */
  status: FaqStatus
  /** Plain text, shown as the section heading. */
  question: string
  /** Markdown. Review flags live in it as HTML comments, as in the other pages. */
  answer: string
}

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Parses the raw JSON and rejects anything that is not a non-empty list of complete entries. */
export function parseFaq(raw: string): FaqEntry[] {
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error("faq.json must be a non-empty array of entries")
  }
  const seen = new Set<string>()
  return data.map((item: unknown, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`faq.json entry ${index} is not an object`)
    }
    const { id, status, question, answer } = item as Record<string, unknown>
    if (typeof id !== "string" || !KEBAB_CASE.test(id)) {
      throw new Error(`faq.json entry ${index}: id must be a kebab-case string`)
    }
    if (seen.has(id)) throw new Error(`faq.json: duplicate id "${id}"`)
    seen.add(id)
    if (typeof status !== "string" || !(FAQ_STATUSES as readonly string[]).includes(status)) {
      throw new Error(`faq.json entry "${id}": status must be one of ${FAQ_STATUSES.join(", ")}`)
    }
    if (typeof question !== "string" || question.trim() === "") {
      throw new Error(`faq.json entry "${id}": question must be a non-empty string`)
    }
    if (typeof answer !== "string" || answer.trim() === "") {
      throw new Error(`faq.json entry "${id}": answer must be a non-empty string`)
    }
    return { id, status: status as FaqStatus, question, answer }
  })
}

export type FaqRenderOptions = {
  /** Render `draft` entries too, each labeled. Local development only; see src/env.ts. */
  showDrafts: boolean
}

/** The entries that render: `published` only. */
export function publishedFaq(entries: FaqEntry[]): FaqEntry[] {
  return entries.filter((entry) => entry.status === "published")
}

/** Refuses hosted builds that would bundle unsigned FAQ copy. */
export function assertNoDraftFaq(raw: string): void {
  const drafts = parseFaq(raw)
    .filter((entry) => entry.status === "draft")
    .map((entry) => entry.id)
  if (drafts.length > 0) {
    throw new Error(`Build refused: draft FAQ entries in content/faq.json: ${drafts.join(", ")}`)
  }
}

/** The entries a page renders: every entry in local development, published ones otherwise. */
export function visibleFaq(entries: FaqEntry[], { showDrafts }: FaqRenderOptions): FaqEntry[] {
  return showDrafts ? entries : publishedFaq(entries)
}

/** Inline HTML: marked passes it through, and `.dlw-doc-draft` in app.css styles it. */
const DRAFT_LABEL = '<span class="dlw-doc-draft">Draft</span>'
const DRAFT_NOTE =
  '_Entries marked "Draft" are not yet published and do not appear on the live site._'

/**
 * One markdown document: the page title, then each visible question as a section. Drafts are
 * filtered here, so no caller can render one on a hosted build by accident; in local development each
 * draft heading carries a label and the page opens with a note saying so.
 */
export function faqMarkdown(entries: FaqEntry[], options: FaqRenderOptions): string {
  const visible = visibleFaq(entries, options)
  const sections = visible.map((entry) => {
    const label = entry.status === "draft" ? ` ${DRAFT_LABEL}` : ""
    return `## ${entry.question}${label}\n\n${entry.answer}`
  })
  const note = visible.some((entry) => entry.status === "draft") ? [DRAFT_NOTE] : []
  return ["# FAQ", ...note, ...sections].join("\n\n") + "\n"
}
