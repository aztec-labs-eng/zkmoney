// Drives attempt() the way ci3 does, once and then again on a retry, against a fake Vitest, and
// checks the flake report's dispositions.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, test } from "node:test"
import { buildReport } from "../src/report.mjs"
import { attempt, attemptsOf, RETRY_LINE } from "../src/unit.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const fake = resolve(here, "fixtures/fake-vitest.mjs")
const file = "test/fixtures/claim.sandbox.test.ts"
const fileId = "packages/tooling/ci-flake/test/fixtures/claim.sandbox.test.ts"
const quarantined = `sdk-1 > ${fileId} > suite > claims`

let dir
let env

beforeEach(() => {
  dir = mkdtempSync(resolve(tmpdir(), "ci-flake-"))
  mkdirSync(resolve(dir, "state"))
  const patterns = resolve(dir, "patterns.yml")
  writeFileSync(
    patterns,
    `tests:
  - regex: "ci-flake/src/cli"
    retry: true
    owners: ["U0000000001"]
  - regex: "^sdk-1 > .*claim\\\\.sandbox\\\\.test\\\\.ts > suite > claims$"
    error_regex: "Timeout"
    owners: ["U0000000001"]
    github: [porco-rosso-j]
    expires: 2026-11-30
`,
  )
  env = {
    CI_FLAKE_DIR: resolve(dir, "flake"),
    CI_FLAKE_PATTERNS: patterns,
    FAKE_STATE: resolve(dir, "state"),
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const failing = (name, message = "Timeout 30000ms exceeded") => ({
  file,
  name,
  status: "failed",
  message,
})
const passing = (name) => ({ file, name, status: "passed" })

async function play(plan, calls = plan.length) {
  Object.assign(process.env, env, { FAKE_PLAN: JSON.stringify(plan) })
  const codes = []
  for (let call = 0; call < calls; call++)
    codes.push(
      await attempt({
        unit: "sdk-1",
        runner: "vitest",
        args: [process.execPath, fake, "--shard=1/4"],
        cwd: resolve(here, ".."),
        env: process.env,
      }),
    )
  return { codes, report: buildReport(env.CI_FLAKE_DIR, { env: {} }) }
}

const calls = () =>
  readFileSync(resolve(env.FAKE_STATE, "calls.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse)

test("a quarantined test that fails and then passes is flaked", async () => {
  const { codes, report } = await play([
    { tests: [failing("claims"), passing("pays")] },
    { tests: [passing("claims")] },
  ])
  assert.deepEqual(codes, [1, 0])
  const [first] = attemptsOf(env.CI_FLAKE_DIR, "sdk-1")
  assert.equal(first.retryEligible, true)
  assert.equal(first.failures[0].pattern.expires, "2026-11-30")
  // The retry runs only the failed file, without the shard that selected it.
  const retry = calls()[1]
  assert.ok(!retry.some((arg) => arg.startsWith("--shard")))
  assert.ok(retry.includes(file))
  assert.deepEqual(report.units, [
    { unit: "sdk-1", runner: "vitest", status: "flaked", attempts: 2 },
  ])
  assert.equal(report.tests.length, 1)
  const [flaked] = report.tests
  assert.equal(flaked.id, quarantined)
  assert.equal(flaked.disposition, "flaked")
  assert.deepEqual(flaked.pattern.github, ["porco-rosso-j"])
  assert.deepEqual(
    flaked.attempts.map((outcome) => outcome.status),
    ["failed", "passed"],
  )
  assert.match(flaked.attempts[0].excerpt, /Timeout/)
  assert.equal(flaked.attempts[0].log, "units/sdk-1/attempt-1/output.log")
})

test("a quarantined test that fails twice is failed", async () => {
  const { codes, report } = await play([
    { tests: [failing("claims")] },
    { tests: [failing("claims")] },
  ])
  assert.deepEqual(codes, [1, 1])
  assert.equal(report.units[0].status, "failed")
  assert.equal(report.tests[0].disposition, "failed")
  assert.deepEqual(
    report.tests[0].attempts.map((outcome) => outcome.status),
    ["failed", "failed"],
  )
})

test("a failure no entry matches is unmatched and is not retried", async () => {
  const { codes, report } = await play(
    [{ tests: [failing("claims"), failing("pays", "expected 1 to be 2")] }, { tests: [] }],
    2,
  )
  // ci3 can still match its gate against the log; the second call refuses to rerun.
  assert.deepEqual(codes, [1, 1])
  assert.equal(calls().length, 1)
  assert.equal(attemptsOf(env.CI_FLAKE_DIR, "sdk-1")[0].retryEligible, false)
  const dispositions = Object.fromEntries(report.tests.map((t) => [t.name, t.disposition]))
  assert.deepEqual(dispositions, { "suite > claims": "failed", "suite > pays": "unmatched" })
  assert.equal(report.units[0].status, "failed")
})

test("a matching error_regex is required", async () => {
  const { report } = await play([{ tests: [failing("claims", "expected 1 to be 2")] }], 1)
  assert.equal(report.tests[0].disposition, "unmatched")
  assert.equal(report.tests[0].pattern, null)
})

test("a failure the harness tolerates is tolerated", async () => {
  await play([{ tests: [failing("pays", "SQLITE_CANTOPEN")] }], 1)
  writeFileSync(
    resolve(env.CI_FLAKE_DIR, "units/sdk-1/tolerated.json"),
    JSON.stringify({ reason: "known SQLite flake" }),
  )
  const report = buildReport(env.CI_FLAKE_DIR, { env: {} })
  assert.equal(report.units[0].status, "tolerated")
  assert.equal(report.units[0].tolerated, "known SQLite flake")
  assert.equal(report.tests[0].disposition, "tolerated")
})

test("a crash without a report is one failure of the whole unit, with the log tail", async () => {
  const { report } = await play([{ crash: "Error: connect ECONNREFUSED 127.0.0.1:8080" }], 1)
  assert.equal(report.tests[0].id, "sdk-1 > (unit)")
  assert.equal(report.tests[0].disposition, "unmatched")
  assert.match(report.tests[0].attempts[0].excerpt, /ECONNREFUSED/)
})

test("an attempt that passes leaves no test in the report", async () => {
  const { codes, report } = await play([{ tests: [passing("claims")] }])
  assert.deepEqual(codes, [0])
  assert.deepEqual(report.tests, [])
  assert.equal(report.units[0].status, "passed")
  assert.equal(report.schema, "obsidion.flake-report")
})

test("the retry line is ci3's gate in the repository's patterns file", async () => {
  const patterns = readFileSync(resolve(here, "../../../../.test_patterns.yml"), "utf8")
  assert.match(patterns, /error_regex: "ci-flake: retry eligible"/)
  assert.match(RETRY_LINE, /ci-flake: retry eligible/)
})

test("each test's disposition follows its own outcomes in the two attempts", async () => {
  const { report } = await play([
    { tests: [failing("claims"), passing("pays")] },
    { tests: [passing("claims"), failing("pays", "expected 1 to be 2")] },
  ])
  const byName = Object.fromEntries(report.tests.map((t) => [t.name, t]))
  assert.equal(byName["suite > claims"].disposition, "flaked")
  assert.equal(byName["suite > pays"].disposition, "unmatched")
  assert.deepEqual(
    byName["suite > pays"].attempts.map((outcome) => outcome.status),
    ["passed", "failed"],
  )
  assert.equal(report.units[0].status, "failed")
})

test("a retry that does not run the test leaves it failed", async () => {
  const { report } = await play([{ tests: [failing("claims")] }, { tests: [] }])
  assert.equal(report.tests[0].disposition, "failed")
  assert.deepEqual(
    report.tests[0].attempts.map((outcome) => outcome.status),
    ["failed", "not-run"],
  )
})

test("the report lists every quarantine entry", async () => {
  const { report } = await play([{ tests: [passing("claims")] }])
  const buildWith = buildReport(env.CI_FLAKE_DIR, { env })
  assert.deepEqual(
    buildWith.quarantine.map((entry) => [entry.github, entry.expires]),
    [[["porco-rosso-j"], "2026-11-30"]],
  )
  assert.ok(Array.isArray(report.quarantine))
})
