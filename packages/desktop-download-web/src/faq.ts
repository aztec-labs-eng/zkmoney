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
   * Editorial state. `draft` is copy that has not had its final sign-off; `published` has. Only
   * `published` entries render, and the page and its sidebar link exist only while at least one
   * entry is published.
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

/** The entries that render: `published` only. */
export function publishedFaq(entries: FaqEntry[]): FaqEntry[] {
  return entries.filter((entry) => entry.status === "published")
}

/**
 * One markdown document: the page title, then each published question as a section. Drafts are
 * dropped here, so no caller can render one by accident.
 */
export function faqMarkdown(entries: FaqEntry[]): string {
  const sections = publishedFaq(entries).map((entry) => `## ${entry.question}\n\n${entry.answer}`)
  return ["# FAQ", ...sections].join("\n\n") + "\n"
}
