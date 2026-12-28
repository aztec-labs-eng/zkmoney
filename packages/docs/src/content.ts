import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { type DocPage, FAQ_DOC_ID, markdownPath } from "./docs"
import { type FaqRenderOptions, faqMarkdown, parseFaq, visibleFaq } from "./faq"
import { findReviewComments, reviewGuardMessage } from "./reviewComments"

/**
 * The FAQ page's markdown, which the build writes from content/faq.json. It is generated, so git
 * ignores it and the review-comment guard reads faq.json instead.
 */
export const FAQ_DOC_FILE = `${FAQ_DOC_ID}.md`

/** Whether the FAQ page renders on this build: at least one entry is visible. */
export function faqVisible(contentDir: string, options: FaqRenderOptions): boolean {
  return visibleFaq(readFaq(contentDir), options).length > 0
}

function readFaq(contentDir: string) {
  return parseFaq(readFileSync(join(contentDir, "faq.json"), "utf8"))
}

/**
 * Writes the FAQ page into content/ so Docusaurus renders it like every other doc, and removes it
 * when no entry renders, so the page and its sidebar link go together. Writes only on a change,
 * so the dev server's file watcher does not loop.
 */
export function writeFaqDoc(contentDir: string, options: FaqRenderOptions): boolean {
  const entries = readFaq(contentDir)
  const target = join(contentDir, FAQ_DOC_FILE)
  if (visibleFaq(entries, options).length === 0) {
    rmSync(target, { force: true })
    return false
  }
  const markdown = faqMarkdown(entries, options)
  if (!existsSync(target) || readFileSync(target, "utf8") !== markdown)
    writeFileSync(target, markdown)
  return true
}

/**
 * Writes each page's markdown to its route plus `.md` under `outDir`, a static directory, so the
 * dev server and the build both serve it beside the page. Writes only on a change.
 */
export function writeMarkdownCopies(contentDir: string, outDir: string, pages: DocPage[]): void {
  for (const page of pages) {
    const markdown = `${readFileSync(join(contentDir, `${page.id}.md`), "utf8").trim()}\n`
    const target = join(outDir, markdownPath(page))
    if (existsSync(target) && readFileSync(target, "utf8") === markdown) continue
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, markdown)
  }
}

/** The committed content files: every page's markdown but the generated FAQ, and faq.json. */
export function committedContent(contentDir: string): { path: string; text: string }[] {
  return readdirSync(contentDir)
    .filter((name) => (name.endsWith(".md") && name !== FAQ_DOC_FILE) || name.endsWith(".json"))
    .sort()
    .map((name) => ({
      path: `content/${name}`,
      text: readFileSync(join(contentDir, name), "utf8"),
    }))
}

/** Refuses a production build while any content file still carries a review comment. */
export function assertNoReviewComments(contentDir: string): void {
  const found = findReviewComments(committedContent(contentDir))
  if (found.length > 0) throw new Error(reviewGuardMessage(found))
}
