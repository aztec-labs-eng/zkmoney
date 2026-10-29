import assert from "node:assert/strict"
import { test } from "node:test"
import { codeownersFor, parseCodeowners } from "../src/codeowners.mjs"
import { flakyOccurrences, planTriage, testKey } from "../src/triage.mjs"

const codeowners = parseCodeowners(`# Last matching pattern wins
/packages/sdk/ @porco-rosso-j
/packages/web-wallet/ @Thunkar @aztec-labs-eng/wallet
/packages/web-wallet/e2e/ @madztheo
`)

const run = (attempt) => ({
  runId: 7,
  runAttempt: attempt,
  url: "https://github.com/o/r/actions/runs/7",
  headRef: "feature",
  sha: "abc",
})
const outcome = (attempt, status, excerpt = "") => ({
  attempt,
  status,
  excerpt,
  log: `units/u/attempt-${attempt}/output.log`,
})
const sdkTest = (disposition, pattern = null) => ({
  id: "sdk-sandbox-1 > packages/sdk/test/a.sandbox.test.ts > a > claims",
  suite: "sdk-sandbox-1",
  file: "packages/sdk/test/a.sandbox.test.ts",
  name: "a > claims",
  disposition,
  pattern,
  attempts: [outcome(1, "failed", "Timeout 30000ms"), outcome(2, "passed")],
})
const report = (attempt, tests, units) => ({
  run: run(attempt),
  artifact: `flake-report-sdk-sandbox-1-${attempt}`,
  units,
  tests,
})

test("a flaked test opens an issue assigned to and pinging its quarantine owners", () => {
  const pattern = { regex: "claims", github: ["dbanks12"], expires: "2026-11-30" }
  const occurrences = flakyOccurrences(
    [report(1, [sdkTest("flaked", pattern)], [{ unit: "sdk-sandbox-1", status: "flaked" }])],
    1,
  )
  const [action] = planTriage(occurrences, [], codeowners)
  assert.equal(action.kind, "create")
  assert.deepEqual(action.assignees, ["dbanks12"])
  assert.deepEqual(action.labels, ["flaky-test", "deflake-wanted"])
  assert.match(action.body, new RegExp(`ci-flake-test: ${testKey(occurrences[0].test.id)}`))
  assert.match(action.body, /expires 2026-11-30/)
  assert.match(
    action.comment,
    /^<!-- ci-flake-occurrence: 7\/1\/\w+ -->\n@dbanks12: `sdk-sandbox-1 > .* > a > claims` flaked in \[run 7 attempt 1\]/,
  )
  assert.match(action.comment, /Timeout 30000ms/)
  assert.match(
    action.comment,
    /`units\/u\/attempt-1\/output.log` in the `flake-report-sdk-sandbox-1-1` artifact/,
  )
})

test("a test with an open issue gets a comment, not a second issue", () => {
  const occurrences = flakyOccurrences([report(1, [sdkTest("flaked")], [])], 1)
  const key = testKey(occurrences[0].test.id)
  const [action] = planTriage(
    occurrences,
    [{ number: 41, body: `<!-- ci-flake-test: ${key} -->\nold` }],
    codeowners,
  )
  assert.deepEqual([action.kind, action.issue], ["comment", 41])
  assert.match(action.comment, /\n@porco-rosso-j: /)
})

test("without quarantine owners the last matching CODEOWNERS rule owns the test", () => {
  const e2e = {
    ...sdkTest("tolerated"),
    id: "e2e-onboarding-claim > packages/web-wallet/e2e/onboarding/claim.spec.ts > claims",
    suite: "e2e-onboarding-claim",
    file: "packages/web-wallet/e2e/onboarding/claim.spec.ts",
  }
  const [action] = planTriage(flakyOccurrences([report(1, [e2e], [])], 1), [], codeowners)
  assert.deepEqual(action.assignees, ["madztheo"])
  assert.match(action.body, /@madztheo \(from CODEOWNERS\)/)
  assert.deepEqual(codeownersFor(codeowners, "packages/web-wallet/src/App.tsx"), [
    "Thunkar",
    "aztec-labs-eng/wallet",
  ])
})

test("a team owner is pinged but not assigned", () => {
  const pattern = { regex: "x", github: ["aztec-labs-eng/wallet", "Thunkar"] }
  const [action] = planTriage(
    flakyOccurrences([report(1, [sdkTest("flaked", pattern)], [])], 1),
    [],
    codeowners,
  )
  assert.deepEqual(action.assignees, ["Thunkar"])
  assert.match(action.comment, /\n@aztec-labs-eng\/wallet @Thunkar: /)
})

test("a failure whose unit passes when the run is re-run is flaky", () => {
  const failed = { ...sdkTest("unmatched"), attempts: [outcome(1, "failed", "boom")] }
  const reports = [
    report(1, [failed], [{ unit: "sdk-sandbox-1", status: "failed" }]),
    report(2, [], [{ unit: "sdk-sandbox-1", status: "passed" }]),
  ]
  const occurrences = flakyOccurrences(reports, 2)
  assert.equal(occurrences.length, 1)
  assert.equal(occurrences[0].reason, "passed on re-run")
  assert.equal(occurrences[0].run.runAttempt, 1)
  // The first attempt's own triage saw no flake; a unit that fails again is no flake either.
  assert.deepEqual(flakyOccurrences(reports, 1), [])
  const failedAgain = [reports[0], report(2, [], [{ unit: "sdk-sandbox-1", status: "failed" }])]
  assert.deepEqual(flakyOccurrences(failedAgain, 2), [])
})

test("triage of a later attempt does not repeat an earlier attempt's flakes", () => {
  const reports = [report(1, [sdkTest("flaked")], []), report(2, [], [])]
  assert.deepEqual(flakyOccurrences(reports, 2), [])
})

test("failed and unmatched tests in the current attempt are not flakes", () => {
  const reports = [report(1, [sdkTest("failed"), { ...sdkTest("unmatched"), id: "other" }], [])]
  assert.deepEqual(flakyOccurrences(reports, 1), [])
})

test("an earlier failure seen by two later attempts is one occurrence", () => {
  const failed = { ...sdkTest("unmatched"), attempts: [outcome(1, "failed", "boom")] }
  const reports = [
    report(1, [failed], [{ unit: "sdk-sandbox-1", status: "failed" }]),
    report(2, [], [{ unit: "sdk-sandbox-1", status: "passed" }]),
    report(3, [], [{ unit: "sdk-sandbox-1", status: "passed" }]),
  ]
  const [second] = planTriage(flakyOccurrences(reports, 2), [], codeowners)
  const [third] = planTriage(flakyOccurrences(reports, 3), [], codeowners)
  assert.equal(second.marker, third.marker)
})
