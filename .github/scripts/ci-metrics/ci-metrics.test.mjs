import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { collect } from "./cli.mjs"
import {
  countTestFiles,
  growth,
  markdown,
  parseTestLog,
  percentile,
  redSpans,
  runnerClass,
  summarize,
} from "./metrics.mjs"

// Trimmed real responses for four CI runs, and a migration-shard log excerpt.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/github.json", import.meta.url), "utf8"))
const WINDOW = { since: "2026-10-24T00:00:00Z", until: "2026-10-27T00:00:00Z" }

function fakeApi({ capFirst = false } = {}) {
  const calls = []
  return {
    calls,
    async get(path) {
      calls.push(path)
      const created = /created=([^&]+)/.exec(path)
      if (created) {
        const [lo, hi] = created[1].split("..").map(Date.parse)
        const runs = fixture.runs.filter(
          (r) => Date.parse(r.created_at) >= lo && Date.parse(r.created_at) <= hi,
        )
        const capped = capFirst && calls.length === 1
        return { total_count: capped ? 1001 : runs.length, workflow_runs: capped ? [] : runs }
      }
      const id = /runs\/(\d+)\/jobs/.exec(path)[1]
      return fixture.jobs[id]
    },
    async text() {
      return fixture.log
    },
  }
}

const snapshot = (
  runs,
  window = { start: "2026-10-20T00:00:00Z", end: "2026-10-21T00:00:00Z" },
) => ({
  version: 1,
  repo: "o/r",
  workflow: "ci.yml",
  window,
  runs,
})
const t = (min) => new Date(Date.parse("2026-10-20T00:00:00Z") + min * 60_000).toISOString()
const job = (
  name,
  conclusion,
  start,
  end,
  { attempt = 1, runner = "on-demand", created = start } = {},
) => ({
  id: Math.random(),
  name,
  attempt,
  conclusion,
  runner,
  createdAt: t(created),
  startedAt: t(start),
  completedAt: t(end),
})
const run = (id, fields, jobs) => ({
  id,
  attempt: Math.max(1, ...jobs.map((j) => j.attempt)),
  event: "pull_request",
  branch: `b${id}`,
  sha: `s${id}`,
  pr: id,
  conclusion: "success",
  createdAt: t(0),
  startedAt: t(0),
  updatedAt: t(60),
  jobs,
  ...fields,
})

test("runner class comes from the job labels", () => {
  const labels = Object.values(fixture.jobs).flatMap((j) =>
    j.jobs.map((x) => runnerClass(x.labels)),
  )
  assert.deepEqual([...new Set(labels)].sort(), ["github-hosted", "on-demand", "spot", "unknown"])
})

test("collect splits a capped window, drops re-run copies and parses sampled logs", async () => {
  const api = fakeApi({ capFirst: true })
  const snap = await collect(api, { repo: "o/r", workflow: "ci.yml", ...WINDOW, logSample: 1 })
  assert.ok(api.calls.filter((c) => c.includes("created=")).length >= 3)
  assert.deepEqual(
    snap.runs.map((r) => r.id),
    [...fixture.runs]
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .map((r) => r.id),
  )
  const rerun = snap.runs.find((r) => r.id === 40136770720)
  const perAttempt = (n) => rerun.jobs.filter((j) => j.attempt === n).length
  assert.equal(perAttempt(1), 28)
  assert.ok(perAttempt(2) < 28 && perAttempt(3) < 28, "copied jobs remain")
  const logged = snap.runs.flatMap((r) => r.jobs).filter((j) => j.log)
  assert.ok(logged.length > 0)
  assert.ok(logged.every((j) => j.log.allDisabled === true && j.name.includes("Web Wallet E2E")))
})

test("a log with only preflight passes and skipped suites is all disabled", () => {
  assert.deepEqual(parseTestLog(fixture.log), { ran: 0, skipped: 1, harness: 0, allDisabled: true })
  const ran = `${fixture.log}\n2026-10-27T18:48:37Z   ✓  9 [wallet] › e2e/bridge/a.spec.ts:1:1 › works (1s)`
  assert.equal(parseTestLog(ran).allDisabled, false)
  assert.equal(parseTestLog("\x1b[32mPASS send-flow (42s)\x1b[0m").allDisabled, false)
  assert.equal(parseTestLog("no tests here").allDisabled, null)
})

test("the collected fixture summarizes without copied hours", async () => {
  const snap = await collect(fakeApi(), { repo: "o/r", workflow: "ci.yml", ...WINDOW })
  const s = summarize({ ...snap, window: { start: WINDOW.since, end: WINDOW.until } })
  assert.equal(s.volume.runs, 4)
  assert.ok(s.cost.waste.rerunAttemptHours > 0)
  assert.ok(s.cost.byAttemptOutcome.cancelled > 0)
  assert.match(markdown(s), /## Reliability/)
})

test("red spans run from a failed push to the next successful push and skip cancellations", () => {
  const push = (id, conclusion, created, updated) =>
    run(
      id,
      { event: "push", branch: "next", conclusion, createdAt: t(created), updatedAt: t(updated) },
      [],
    )
  const runs = [
    push(1, "success", 0, 30),
    push(2, "failure", 60, 120),
    push(3, "cancelled", 130, 140),
    push(4, "failure", 150, 200),
    push(5, "success", 300, 360),
    push(6, "timed_out", 1300, 1380),
    run(7, { branch: "next", conclusion: "success", updatedAt: t(1390) }, []),
  ]
  const r = redSpans(runs, t(0), t(1440))
  assert.equal(r.spans.length, 2)
  assert.equal(r.spans[0].hours, 4)
  assert.equal(r.spans[1].fixRun, null)
  assert.equal(r.redHours, 5)
})

test("latency, waste, first-attempt failures, flakes and queue", () => {
  const full = (id, end, conclusion = "success") =>
    run(id, { conclusion }, [
      job("Plan package tasks", "success", 0, 1, { runner: "github-hosted" }),
      job("Sandbox Tests / SDK Integration Tests (1/4)", "success", 2, 20, { created: 1 }),
      job("Sandbox Tests / Web Wallet E2E (ordinary)", conclusion, 2, end, { created: 1 }),
      job("gate", conclusion, end + 1, end + 2, { runner: "github-hosted" }),
    ])
  const flaky = run(3, { sha: "x", attempt: 2 }, [
    job("Package Tasks / Declared package tasks", "failure", 1, 11),
    job("gate", "failure", 12, 13, { runner: "github-hosted" }),
    job("Package Tasks / Declared package tasks", "success", 20, 30, { attempt: 2, created: 14 }),
    job("gate", "success", 31, 32, { attempt: 2, runner: "github-hosted" }),
  ])
  const partial = run(4, { conclusion: "cancelled" }, [
    job("Package Tasks / Declared package tasks", "cancelled", 0, 6),
  ])
  const draft = run(5, { conclusion: "skipped" }, [job("Plan package tasks", "skipped", 0, 0)])
  const s = summarize(
    snapshot([full(1, 30), full(2, 50), full(6, 40, "failure"), flaky, partial, draft]),
  )

  assert.deepEqual(s.latency.fullSuccessWallMin, { n: 2, p50: 32, p90: 52 })
  assert.deepEqual(s.latency.firstFailureMin, { n: 2, p50: 11, p90: 40 })
  assert.deepEqual(s.latency.criticalPath, [
    { job: "Sandbox Tests / Web Wallet E2E (ordinary)", share: 1 },
  ])
  assert.deepEqual(
    s.cost.byJob.find((j) => j.job.includes("E2E")),
    {
      job: "Sandbox Tests / Web Wallet E2E (ordinary)",
      runner: "on-demand",
      runs: 3,
      hours: 1.9,
      successP50Min: 28,
    },
  )
  assert.equal(s.cost.waste.cancelledHours, 0.1)
  assert.equal(s.cost.waste.rerunAttemptHours, 0.2)
  assert.equal(s.volume.prRuns, 5)
  assert.deepEqual(s.reliability.flakes, [
    { job: "Package Tasks / Declared package tasks", failedShas: 1, flakyShas: 1 },
  ])
  const e2e = s.reliability.firstAttemptFailure.find((x) => x.job.includes("E2E"))
  assert.deepEqual(e2e, {
    job: "Sandbox Tests / Web Wallet E2E (ordinary)",
    runs: 3,
    failed: 1,
    rate: 0.333,
  })
  assert.equal(s.queue["on-demand"].p90, 6)
})

test("all-disabled waste scales the sampled share to the job's successful hours", () => {
  const e2e = (id, allDisabled) => {
    const j = job("Sandbox Tests / Web Wallet E2E (migration)", "success", 0, 30)
    if (allDisabled !== undefined) j.log = { allDisabled }
    return run(id, {}, [j])
  }
  const s = summarize(snapshot([e2e(1, true), e2e(2, false), e2e(3), e2e(4)]))
  assert.deepEqual(s.cost.waste.allDisabledJobs, [
    {
      job: "Sandbox Tests / Web Wallet E2E (migration)",
      sampled: 2,
      allDisabled: 1,
      estimatedHours: 1,
    },
  ])
})

test("test files count per package and grow between refs", () => {
  const before = countTestFiles([
    "package.json",
    "packages/sdk/package.json",
    "packages/sdk/test/a.test.ts",
    "packages/sdk/test/b.sandbox.test.ts",
    "packages/web-wallet/package.json",
    "packages/web-wallet/e2e/x.spec.ts",
    "packages/web-wallet/src/x.ts",
    "scripts/ci-plan.test.mjs",
  ])
  assert.deepEqual(before, { "(root)": 1, "packages/sdk": 2, "packages/web-wallet": 1 })
  const g = growth(before, { ...before, "packages/sdk": 5, "packages/core": 1 })
  assert.deepEqual(g.total, { before: 4, after: 8, change: 4 })
  assert.deepEqual(
    g.packages.find((p) => p.pkg === "packages/core"),
    { pkg: "packages/core", before: 0, after: 1, change: 1 },
  )
})

test("percentile uses nearest rank", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 0.5), 3)
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9)
  assert.equal(percentile([], 0.5), null)
})
