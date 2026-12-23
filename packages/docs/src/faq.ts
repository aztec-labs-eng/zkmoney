/**
 * The FAQ is structured content: a list of question/answer entries in content/faq.json rather
 * than a markdown file. Adding, removing or reordering a question is an edit to one entry. The
 * list is rendered to markdown here so the page goes through the same pipeline, sidebar and link
 * check as every other doc. The page opens with a contents list, grouped when entries name a group,
 * and each question heading carries its entry id as an explicit anchor so a contents link survives
 * a reworded question.
 */
export type FaqStatus = "draft" | "published"
export const FAQ_STATUSES: readonly FaqStatus[] = ["draft", "published"]

/** What a question is about: using the wallet, or how it works underneath. */
export const FAQ_GROUPS = {
  "using": "Using zk.money",
  "how-it-works": "How zk.money works",
} as const
export type FaqGroup = keyof typeof FAQ_GROUPS

export type FaqEntry = {
  /** Stable key for the entry, kebab-case. Never shown; exists so an edit can name the entry. */
  id: string
  /**
   * Editorial state. `draft` is copy that has not had its final sign-off; `published` has. A
   * production build renders `published` only, and the page and its sidebar link exist only while
   * something renders. A preview build (see src/env.ts) renders drafts too, each under a label.
   */
  status: FaqStatus
  /** Labels the entry's run of the contents list. Entries of one group sit together in the file. */
  group?: FaqGroup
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
    const { id, status, group, question, answer } = item as Record<string, unknown>
    if (typeof id !== "string" || !KEBAB_CASE.test(id)) {
      throw new Error(`faq.json entry ${index}: id must be a kebab-case string`)
    }
    if (seen.has(id)) throw new Error(`faq.json: duplicate id "${id}"`)
    seen.add(id)
    if (typeof status !== "string" || !(FAQ_STATUSES as readonly string[]).includes(status)) {
      throw new Error(`faq.json entry "${id}": status must be one of ${FAQ_STATUSES.join(", ")}`)
    }
    if (group !== undefined && !(typeof group === "string" && Object.hasOwn(FAQ_GROUPS, group))) {
      throw new Error(
        `faq.json entry "${id}": group must be one of ${Object.keys(FAQ_GROUPS).join(", ")}`,
      )
    }
    if (typeof question !== "string" || question.trim() === "") {
      throw new Error(`faq.json entry "${id}": question must be a non-empty string`)
    }
    if (typeof answer !== "string" || answer.trim() === "") {
      throw new Error(`faq.json entry "${id}": answer must be a non-empty string`)
    }
    return {
      id,
      status: status as FaqStatus,
      ...(group === undefined ? {} : { group: group as FaqGroup }),
      question,
      answer,
    }
  })
}

export type FaqRenderOptions = {
  /** Render `draft` entries too, each labeled. Preview builds only; see src/env.ts. */
  showDrafts: boolean
}

/** The entries that render: `published` only. */
export function publishedFaq(entries: FaqEntry[]): FaqEntry[] {
  return entries.filter((entry) => entry.status === "published")
}

/** The entries a build renders: every entry on a preview, published ones otherwise. */
export function visibleFaq(entries: FaqEntry[], { showDrafts }: FaqRenderOptions): FaqEntry[] {
  return showDrafts ? entries : publishedFaq(entries)
}

/** Inline HTML: Docusaurus renders it, and `.dlw-doc-draft` in src/css/custom.css styles it. */
const DRAFT_LABEL = '<span class="dlw-doc-draft">Draft</span>'
const DRAFT_NOTE =
  '_Entries marked "Draft" are not yet published and do not appear on the live site._'
const INTRO = "Answers to common questions about zk.money."

/** A question heading with its stable anchor. The id is explicit so a reworded question keeps it. */
function heading(entry: FaqEntry): string {
  const label = entry.status === "draft" ? ` ${DRAFT_LABEL}` : ""
  return `## ${entry.question}${label} {#${entry.id}}`
}

/** Inline HTML, styled by `.dlw-faq-group` in src/css/custom.css. */
const groupLabel = (group: FaqGroup) => `<p class="dlw-faq-group">${FAQ_GROUPS[group]}</p>`

/** One link per visible question, in the order the page renders them, under its group's label. */
function contents(visible: FaqEntry[]): string {
  const blocks: string[][] = []
  visible.forEach((entry, index) => {
    const label = entry.status === "draft" ? ` ${DRAFT_LABEL}` : ""
    const link = `- [${entry.question}](#${entry.id})${label}`
    const startsGroup = entry.group !== undefined && entry.group !== visible[index - 1]?.group
    if (index === 0 || startsGroup) blocks.push(startsGroup ? [groupLabel(entry.group!), ""] : [])
    blocks.at(-1)!.push(link)
  })
  return blocks.map((block) => block.join("\n")).join("\n\n")
}

/**
 * One markdown document: the page title, an intro, a contents list, then each visible question as
 * a section. Drafts are filtered here, so no caller can render one on a production build by
 * accident; on a preview each draft heading and contents entry carries a label and the page opens
 * with a note saying so.
 */
export function faqMarkdown(entries: FaqEntry[], options: FaqRenderOptions): string {
  const visible = visibleFaq(entries, options)
  if (visible.length === 0) return "# FAQ\n"
  const sections = visible.map((entry) => `${heading(entry)}\n\n${entry.answer}`)
  const note = visible.some((entry) => entry.status === "draft") ? [DRAFT_NOTE] : []
  return ["# FAQ", INTRO, ...note, contents(visible), ...sections].join("\n\n") + "\n"
}
