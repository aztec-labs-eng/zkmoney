import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { FAQ_DOC_FILE, assertNoReviewComments, committedContent } from "../src/content"

describe("the production review-comment guard", () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  function content(files: Record<string, string>): string {
    dir = mkdtempSync(join(tmpdir(), "content-"))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return dir
  }

  it("refuses a page or a FAQ answer that carries a comment, naming each site", () => {
    const dir = content({
      "a.md": "# A\n\n<!-- TODO -->\n",
      "faq.json": '[{"answer":"<!-- NAMING -->"}]',
    })
    expect(() => assertNoReviewComments(dir)).toThrow(
      /2 review comment\(s\)[\s\S]*content\/a\.md:3[\s\S]*content\/faq\.json:1/,
    )
  })

  it("passes clean content", () => {
    expect(() =>
      assertNoReviewComments(content({ "a.md": "# A\n", "faq.json": "[]" })),
    ).not.toThrow()
  })

  it("reads faq.json rather than the FAQ page the build writes from it", () => {
    const names = committedContent(
      content({ "a.md": "", "faq.json": "[]", [FAQ_DOC_FILE]: "" }),
    ).map((f) => f.path)
    expect(names).toEqual(["content/a.md", "content/faq.json"])
  })
})
