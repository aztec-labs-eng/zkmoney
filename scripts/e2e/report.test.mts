import assert from "node:assert/strict"
import { test } from "node:test"
import { STEP_RECORDS, expectedSuites, summarize, type Mode } from "./report.mjs"

/** A run directory where everything passed, as a path → record lookup. */
function passing(mode: Mode) {
  const files: Record<string, object> = {}
  for (const s of expectedSuites(mode))
    files[`${s.id}/result.json`] = {
      id: s.id,
      phase: s.phase,
      lane: 1,
      status: "passed",
      started: 1,
      finished: 2,
    }
  for (const name of STEP_RECORDS)
    files[`steps/${name}.json`] = { name, status: "passed", finished: 3 }
  return files
}
const reader = (files: Record<string, object>) => (file: string) => files[file] as any

test("a complete shared run passes", () => {
  const files = passing("shared")
  const summary = summarize("shared", reader(files), "success")
  assert.equal(summary.status, "passed")
  assert.deepEqual(summary.failed, [])
  assert.ok(summary.suites.some((s) => s.phase === "expiry"))
  assert.equal(summary.suites.length, Object.keys(files).length - STEP_RECORDS.length)
  assert.deepEqual(summary.steps.at(-1), { name: "cleanup", status: "passed" })
})

test("a canary run expects only its two ordinary suites", () => {
  const summary = summarize("canary", reader(passing("canary")), "success")
  assert.equal(summary.status, "passed")
  assert.deepEqual(
    summary.suites.map((s) => s.id),
    ["onboarding-claim", "bridge-deposit"],
  )
})

test("a failed suite fails the run and is named with its error", () => {
  const files = passing("shared")
  files["onboarding-session/result.json"] = {
    id: "onboarding-session",
    phase: "ordinary",
    lane: 2,
    status: "failed",
    error: "Error: Process exited 1",
  }
  const summary = summarize("shared", reader(files), "success")
  assert.equal(summary.status, "failed")
  assert.deepEqual(summary.failed, ["onboarding-session (failed: Error: Process exited 1)"])
})

test("a suite without a result is missing, not passed", () => {
  const files = passing("shared")
  delete files["bridge-deposit/result.json"]
  const summary = summarize("shared", reader(files), "success")
  assert.equal(summary.status, "failed")
  assert.deepEqual(summary.failed, ["bridge-deposit (missing)"])
  assert.deepEqual(
    summary.suites.find((s) => s.id === "bridge-deposit"),
    { id: "bridge-deposit", phase: "ordinary", status: "missing" },
  )
})

test("a lane that left no record fails the run even when every suite passed", () => {
  const files = passing("shared")
  delete files["steps/lane-3.json"]
  const summary = summarize("shared", reader(files), "success")
  assert.equal(summary.status, "failed")
  assert.deepEqual(summary.failed, ["lane-3 (missing)"])
})

test("a teardown that did not succeed fails the run", () => {
  for (const outcome of ["failure", "cancelled", "skipped", undefined]) {
    const summary = summarize("shared", reader(passing("shared")), outcome)
    assert.equal(summary.status, "failed")
    assert.deepEqual(summary.failed, [
      `cleanup (failed: sandbox:down outcome: ${outcome ?? "unknown"})`,
    ])
  }
})
