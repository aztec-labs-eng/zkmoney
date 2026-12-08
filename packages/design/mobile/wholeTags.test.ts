import assert from "node:assert/strict"
import { test } from "node:test"
import { keepTagsWhole } from "./wholeTags.ts"

test("a tag's hyphens hold to the letter after them, and the text reads the same", () => {
  const cases = [
    ["Request from @cleo-park", "Request from @cleo-\u2060park"],
    ["Send to @a-b-c", "Send to @a-\u2060b-\u2060c"],
    ["Send to @leo", "Send to @leo"],
    ["Sign-in for @cleo-park", "Sign-in for @cleo-\u2060park"],
    ["Rename", "Rename"],
  ]
  for (const [text, whole] of cases) {
    assert.equal(keepTagsWhole(text), whole)
    assert.equal(keepTagsWhole(text).replaceAll("\u2060", ""), text)
  }
})
