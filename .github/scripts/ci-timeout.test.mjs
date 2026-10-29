import assert from "node:assert/strict"
import { test } from "node:test"
import { RAISE_LABEL, raiseTimeout } from "./ci-timeout.mjs"

const github = (labels) => ({
  paginate: async (_method, request) => {
    assert.equal(request.issue_number, 7)
    return labels.map((name) => ({ name }))
  },
  rest: { issues: { listLabelsOnIssue: () => {} } },
})
const repo = { owner: "o", repo: "r" }
const pr = (labels) => ({
  github: github(labels),
  context: {
    eventName: "pull_request",
    repo,
    payload: { pull_request: { number: 7, labels: [] } },
  },
})

test("a pull request raises its timeouts only with the label it carries now", async () => {
  assert.equal(await raiseTimeout(pr([RAISE_LABEL, "ci-draft"])), true)
  assert.equal(await raiseTimeout(pr(["ci-draft"])), false)
})

test("a dispatch reads the raise_timeout input in either encoding", async () => {
  for (const [inputs, expected] of [
    [{ raise_timeout: "true" }, true],
    [{ raise_timeout: true }, true],
    [{ raise_timeout: "false" }, false],
    [{}, false],
    [undefined, false],
  ]) {
    const context = { eventName: "workflow_dispatch", repo, payload: { inputs } }
    assert.equal(await raiseTimeout({ github: github([]), context }), expected)
  }
})

test("push and merge queue runs never raise their timeouts", async () => {
  for (const eventName of ["push", "merge_group", "schedule"]) {
    assert.equal(
      await raiseTimeout({ github: github([RAISE_LABEL]), context: { eventName } }),
      false,
    )
  }
})
