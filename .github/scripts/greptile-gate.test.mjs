import assert from "node:assert/strict"
import { test } from "node:test"
import { latestSummary, status, verdict } from "./greptile-gate.mjs"

const HEAD = "a2ab696a94a8b0f8d9625633c23367f1aedb010d"
const OLD = "6ac49a4e00000000000000000000000000000000"

/** Greptile's summary comment as it posts it, trimmed. */
const summaryBody = (score, sha) => `<!-- greptile_summary -->

<h2>Confidence Score: ${score}/5<a href="https://app.greptile.com/api/retrigger?id=1"><img alt="Retrigger" src="https://greptile-static-assets.s3.amazonaws.com/badges/Retrigger.svg?v=2" align="right"></a></h2>

<h3>Summary</h3>

<!-- greptile_confidence_score:${score} -->

<sub>Reviews (2) · Last reviewed commit: ["Add new chains."](https://github.com/o/r/commit/${sha}) · [Reviewed by Greptile](https://www.greptile.com/)</sub>`

const comment = (body, updated_at = "2026-12-03T15:20:24Z", login = "greptile-apps[bot]") => ({
  user: { login },
  body,
  updated_at,
})
const thread = (isResolved, login = "greptile-apps") => ({
  isResolved,
  comments: { nodes: [{ author: { login } }] },
})

const facts = (over = {}) => ({
  draft: false,
  headSha: HEAD,
  headDate: "2026-12-03T15:14:22Z",
  summary: comment(summaryBody(5, HEAD)),
  threads: [thread(true), thread(false, "someone")],
  ...over,
})

test("the gate passes a ready PR only at 5/5 on the head with no open Greptile thread", () => {
  const cases = [
    ["reviewed head", {}, true],
    ["draft", { draft: true, summary: undefined }, true],
    ["summary edited after the head commit", { summary: comment(summaryBody(5, OLD)) }, true],
    ["no summary", { summary: undefined }, false],
    ["4/5", { summary: comment(summaryBody(4, HEAD)) }, false],
    ["older commit", { summary: comment(summaryBody(5, OLD), "2026-12-03T15:00:00Z") }, false],
    ["open Greptile thread", { threads: [thread(false)] }, false],
  ]
  for (const [name, over, pass] of cases) assert.equal(verdict(facts(over)).pass, pass, name)
})

test("the gate reads Greptile's newest summary, not other comments", () => {
  const comments = [
    comment(summaryBody(5, HEAD), "2026-12-03T16:00:00Z", "someone"),
    comment(summaryBody(3, OLD), "2026-12-03T14:00:00Z"),
    comment("@greptileai review", "2026-12-03T17:00:00Z"),
    comment(summaryBody(5, HEAD), "2026-12-03T15:00:00Z"),
  ]
  assert.equal(latestSummary(comments), comments[3])
})

test("report-only mode turns a failing verdict into a success that names it", () => {
  const fail = { pass: false, description: "score 4/5" }
  assert.deepEqual(status(fail, true), { state: "failure", description: "score 4/5" })
  assert.deepEqual(status(fail, false), {
    state: "success",
    description: "report-only, would fail: score 4/5",
  })
})
