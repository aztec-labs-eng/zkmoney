import { describe, expect, it } from "vitest"
import { findReviewComments } from "../src/reviewComments"

describe("findReviewComments", () => {
  it("reports every comment opener as path:line, in file order", () => {
    const found = findReviewComments([
      { path: "content/a.md", text: "# A\n\n<!-- TODO: x -->\ntext\n<!-- NAMING -->" },
      { path: "content/b.md", text: "clean\n" },
      { path: "content/faq.json", text: '[{"answer": "text <!-- CONFLICT --> more"}]' },
    ])
    expect(found).toEqual(["content/a.md:3", "content/a.md:5", "content/faq.json:1"])
  })
})
