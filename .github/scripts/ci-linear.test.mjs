import assert from "node:assert/strict"
import { test } from "node:test"
import { linkedIssues, responsible } from "./ci-linear.mjs"

test("reads each issue a PR body links once", () => {
  const body = "Part of ZKM-1, and fixes zkm-2. See ZKM-3. Part of ZKM-1 again."
  assert.deepEqual(linkedIssues(body), ["ZKM-1", "ZKM-2"])
  assert.deepEqual(linkedIssues(null), [])
})

const team = {
  author: { slack: "U1", linear: "L1" },
  assignee: { slack: "U2", linear: "L2" },
  merger: { slack: "U3", linear: "L3" },
}

/** A Linear query that assigns each issue in `assignees` (identifier -> user id), or fails. */
const linearWith =
  (assignees) =>
  async (_query, { id }) => {
    if (!(id in assignees)) throw new Error("linear: not found")
    return { issue: { assignee: assignees[id] && { id: assignees[id] } } }
  }

test("tags the PR's author, else a linked issue's assignee, else its merger", async () => {
  const body = "Fixes ZKM-1, fixes ZKM-2, part of ZKM-3"
  const query = linearWith({ "ZKM-2": null, "ZKM-3": "L2" })
  const pr = { author: "labsbox[bot]", body, merger: "merger" }
  assert.equal(await responsible(query, { ...pr, author: "author" }, team), team.author)
  assert.equal(await responsible(query, pr, team), team.assignee)
  assert.equal(await responsible(query, { ...pr, body: "" }, team), team.merger)
  assert.equal(await responsible(query, { body: "Fixes ZKM-1" }, team), undefined)
})
