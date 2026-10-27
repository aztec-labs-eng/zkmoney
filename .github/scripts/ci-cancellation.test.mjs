import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

const workflow = (name) =>
  readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), "utf8")
const ci = workflow("ci")
const sandbox = workflow("ci-sandbox")
const gate = ci.split("\n  gate:\n")[1].match(/    if: >-\n([\s\S]*?)\n    steps:/)[1]
const steps = sandbox.split(/\n      - /).slice(1)
const condition = (block) => block.match(/^        if: (.+)$/m)?.[1]
const evaluate = (expression, cancelled, extra = {}) =>
  runInNewContext(
    expression
      .replace(/\$\{\{|\}\}/g, "")
      .replace("labels.*.name", "labels.map((label) => label.name)"),
    {
      always: () => true,
      cancelled: () => cancelled,
      success: () => false,
      failure: () => true,
      contains: (values, value) => values.includes(value),
      github: {
        event_name: "pull_request",
        event: { pull_request: { draft: false, labels: [] } },
      },
      matrix: { shard: { mode: "ordinary" } },
      ...extra,
    },
  )

test("the required gate reports dependency failures but skips workflow cancellation", () => {
  assert.equal(evaluate(gate, false), true)
  assert.equal(evaluate(gate, true), false)
})

test("the gate preserves draft opt-in and dispatch behavior", () => {
  for (const labels of [[], [{ name: "ci-draft" }]]) {
    const github = {
      event_name: "pull_request",
      event: { pull_request: { draft: true, labels } },
    }
    assert.equal(evaluate(gate, false, { github }), labels.length > 0)
    assert.equal(evaluate(gate, true, { github }), false)
  }
  const github = { event_name: "workflow_dispatch" }
  assert.equal(evaluate(gate, false, { github }), true)
  assert.equal(evaluate(gate, true, { github }), false)
})

test("sandbox cleanup and diagnostics run after failure but skip cancellation", () => {
  const diagnostics = steps.filter((step) =>
    /^name: (?:Stop background processes|Stop sandbox services|Upload sandbox and suite logs|List the CRS cache|Publish shared E2E summary|Upload Playwright report \+ sandbox logs|Upload shared suite reports)\n/.test(
      step,
    ),
  )
  assert.equal(diagnostics.length, 8)
  for (const step of diagnostics) {
    const name = step.split("\n")[0]
    const expression = condition(step)
    assert.ok(expression, name)
    assert.ok(evaluate(expression, false), name)
    assert.equal(evaluate(expression, true), false, name)
  }
})

test("shared reports remain restricted to shared-stack shards", () => {
  for (const name of ["Publish shared E2E summary", "Upload shared suite reports"]) {
    const step = steps.find((step) => step.startsWith(`name: ${name}\n`))
    assert.ok(step, name)
    assert.ok(!evaluate(condition(step), false, { matrix: { shard: {} } }), name)
  }
})

test("the gate rejects failed or cancelled dependencies and accepts unselected suites", () => {
  const script = new URL("./ci-gate-check.sh", import.meta.url)
  for (const result of ["failure", "cancelled"]) {
    const run = spawnSync("bash", [script.pathname], {
      input: `plan success\nsandbox-tests ${result}\n`,
      encoding: "utf8",
    })
    assert.equal(run.status, 1)
    assert.match(run.stdout, /::error::CI failed:/)
  }
  const run = spawnSync("bash", [script.pathname], {
    input: "plan success\npackage-tasks success\nsandbox-tests skipped\n",
    encoding: "utf8",
  })
  assert.equal(run.status, 0)
})
