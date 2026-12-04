import assert from "node:assert/strict"
import { test } from "node:test"
import { fixedIssues } from "./request-fix-review.mjs"

test("reads each issue a PR body fixes once, by Linear's magic words in any case", () => {
  const body = "Fixes ZKM-1, and closes zkm-2. Resolved ZKM-3. Part of ZKM-4. Fixes ZKM-1 again."
  assert.deepEqual(fixedIssues(body), ["ZKM-1", "ZKM-2", "ZKM-3"])
  const links =
    "Closes [ZKM-5](https://linear.app/x/issue/ZKM-5)\nPart of [ZKM-6](https://linear.app/x/issue/ZKM-6)"
  assert.deepEqual(fixedIssues(links), ["ZKM-5"])
  assert.deepEqual(fixedIssues(null), [])
})
