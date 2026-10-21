import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { test } from "node:test"

const workflow = (name) =>
  readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), "utf8")
const job = (source, name) => {
  const start = source.indexOf(`\n  ${name}:\n`)
  assert.ok(start >= 0, `Missing job ${name}`)
  return source.slice(start + 1).split(/\n(?=  [\w-]+:\n)/)[0]
}

// Evaluate the actual job condition, including GitHub's implicit success() for skipped dependencies.
function selected(source, name, needs, inputs = {}, event = "workflow_call") {
  const block = job(source, name)
  const match = block.match(/^    if: (.+)(?:\n((?:      .+\n)*))?/m)
  assert.ok(match, `${name} needs a condition`)
  const expression = match[1] === ">-" ? match[2].trim() : match[1].replace(/^'(.*)'$/, "$1")
  if (
    !/\b(cancelled|always|success|failure)\(/.test(expression) &&
    Object.values(needs).some(({ result }) => result !== "success")
  )
    return false
  return Boolean(
    Function(
      "needs",
      "inputs",
      "github",
      "cancelled",
      `return (${expression.replace(/needs\.([\w-]+)/g, 'needs["$1"]')})`,
    )(needs, inputs, { event_name: event }, () => false),
  )
}

const sandbox = workflow("ci-sandbox")
const ci = workflow("ci")
const consumers = [
  "sdk-tests",
  "metadata-migration",
  "fpc-helpers",
  "front-core-anvil",
  "web-wallet-e2e",
]
const allSuites = { run_sdk: true, run_fpc: true, run_front_core: true, run_e2e: true }

test("sandbox consumers run with prebuilt artifacts and reject failed producers", () => {
  for (const name of consumers) {
    assert.equal(
      selected(
        sandbox,
        name,
        { "build-contracts": { result: "skipped" } },
        { ...allSuites, contracts_prebuilt: true },
      ),
      true,
      name,
    )
    for (const result of ["failure", "cancelled", "skipped"]) {
      assert.equal(
        selected(sandbox, name, { "build-contracts": { result } }, allSuites),
        false,
        name,
      )
    }
    assert.equal(
      selected(sandbox, name, { "build-contracts": { result: "success" } }, allSuites),
      true,
      name,
    )
    assert.equal(
      selected(sandbox, name, { "build-contracts": { result: "success" } }, {}),
      false,
      name,
    )
  }
})

test("standalone dispatch builds once, while a dispatched main CI reuses its producer", () => {
  assert.equal(selected(sandbox, "build-contracts", {}, {}, "workflow_dispatch"), true)
  assert.equal(
    selected(sandbox, "build-contracts", {}, { contracts_prebuilt: true }, "workflow_dispatch"),
    false,
  )
  for (const name of consumers) {
    assert.equal(
      selected(
        sandbox,
        name,
        { "build-contracts": { result: "success" } },
        {},
        "workflow_dispatch",
      ),
      true,
    )
  }
})

test("lightweight package tasks survive a skipped producer, but never a failed producer", () => {
  for (const result of ["success", "skipped", "failure", "cancelled"]) {
    const needs = {
      "plan": { result: "success", outputs: { package_tasks: "true" } },
      "contract-artifacts": { result },
    }
    assert.equal(selected(ci, "package-tasks", needs), ["success", "skipped"].includes(result))
  }
  assert.match(job(ci, "repository-checks"), /needs: plan\n/)
  assert.doesNotMatch(workflow("ci-packages"), /^concurrency:/m)
})

test("the required gate includes producer and repository failures", () => {
  const gate = job(ci, "gate")
  for (const name of ["contract-artifacts", "repository-checks"]) {
    assert.ok(gate.includes(`- ${name}\n`))
    assert.ok(gate.includes(`needs.${name}.result`))
    const result = spawnSync("bash", [new URL("./ci-gate-check.sh", import.meta.url).pathname], {
      input: `plan success\n${name} failure\npackage-tasks skipped\nsandbox-tests skipped\n`,
    })
    assert.equal(result.status, 1)
  }
})
