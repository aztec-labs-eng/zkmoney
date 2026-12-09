import { describe, expect, it } from "vitest"
import { findReviewComments, reviewGuardMessage } from "../src/reviewComments"

describe("findReviewComments", () => {
  it("reports every comment opener as path:line, in file order", () => {
    const found = findReviewComments([
      { path: "content/a.md", text: "# A\n\n<!-- TODO: x -->\ntext\n<!-- NAMING -->" },
      { path: "content/b.md", text: "clean\n" },
      { path: "content/faq.json", text: '[{"answer": "text <!-- CONFLICT --> more"}]' },
    ])
    expect(found).toEqual(["content/a.md:3", "content/a.md:5", "content/faq.json:1"])
  })

  it("finds nothing in clean files", () => {
    expect(findReviewComments([{ path: "content/a.md", text: "# A\n\nNo notes here.\n" }])).toEqual([])
  })
})

describe("reviewGuardMessage", () => {
  it("names the count and every site", () => {
    const message = reviewGuardMessage(["content/a.md:3", "content/faq.json:1"])
    expect(message).toContain("2 review comment(s)")
    expect(message).toContain("  content/a.md:3")
    expect(message).toContain("  content/faq.json:1")
  })
})
