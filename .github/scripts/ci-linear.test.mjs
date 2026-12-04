import assert from "node:assert/strict"
import { test } from "node:test"
import { linkedIssues } from "./ci-linear.mjs"

test("reads each issue a PR body links once", () => {
  const body = "Part of ZKM-1, and fixes zkm-2. See ZKM-3. Part of ZKM-1 again."
  assert.deepEqual(linkedIssues(body), ["ZKM-1", "ZKM-2"])
  const links =
    "Closes [ZKM-4](https://linear.app/x/issue/ZKM-4)\nPart of [ZKM-5](https://linear.app/x/issue/ZKM-5)"
  assert.deepEqual(linkedIssues(links), ["ZKM-4", "ZKM-5"])
  assert.deepEqual(linkedIssues(null), [])
})
