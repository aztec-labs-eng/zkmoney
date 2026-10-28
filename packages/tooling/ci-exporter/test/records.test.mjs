// Record shaping over a real "re-run failed jobs" attempt (run 40140355446, attempt 2, PR #2913).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

import {
  branchClass,
  jobRecords,
  needsPrLookup,
  resolvePr,
  runRecord,
  runnerClass,
  withRunFields,
} from "../src/records.mjs"

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8"))
const run = fixture("run-attempt-2.json")
const { jobs } = fixture("jobs-attempt-2.json")
const commitPulls = fixture("commit-pulls.json")
const opts = { repo: "aztec-labs-eng/obsidion-wallet", costPerSelfHostedHour: 0.59 }

test("runner class comes from the job's labels", () => {
  assert.equal(
    runnerClass(["self-hosted", "linux", "x64", "gantry-aztec-6.0.0-8cpu-ondemand"]),
    "gantry-ondemand",
  )
  assert.equal(runnerClass(["gantry-aztec-8cpu"]), "gantry")
  assert.equal(runnerClass(["ubuntu-latest"]), "github-hosted")
  assert.equal(runnerClass([]), "other")
})

test("branch class separates long-lived pushes from PRs", () => {
  assert.equal(branchClass({ event: "push", head_branch: "next" }, null), "next")
  assert.equal(branchClass({ event: "push", head_branch: "feature" }, null), "other")
  assert.equal(branchClass({ event: "pull_request", head_branch: "x" }, 12), "pr")
  assert.equal(branchClass({ event: "workflow_dispatch", head_branch: "x" }, null), "other")
})

test("a PR run with no pull_requests resolves its PR from the commit", () => {
  assert.deepEqual(run.pull_requests, [])
  assert.equal(needsPrLookup(run), true)
  assert.equal(resolvePr(run, commitPulls), 2913)
  assert.equal(resolvePr({ ...run, pull_requests: [{ number: 7 }] }, null), 7)
  assert.equal(resolvePr({ ...run, event: "push" }, commitPulls), null)
  assert.equal(needsPrLookup({ event: "push", head_branch: "next", pull_requests: [] }), false)
})

test("jobs carried over from the previous attempt count no time", () => {
  const queuedThenCancelled = {
    ...jobs[0],
    id: 1,
    name: "gate",
    conclusion: "cancelled",
    runner_id: null,
    started_at: run.updated_at,
  }
  const recs = jobRecords(run, [...jobs, queuedThenCancelled], opts)
  assert.equal(recs.length, jobs.filter((j) => j.conclusion !== "skipped").length)
  const plan = recs.find((r) => r.job_name === "Plan package tasks")
  assert.equal(plan.reused, true)
  assert.equal(plan.duration_s, 0)
  assert.equal(plan.queue_s, null)
  const e2e = recs.find((r) => r.job_name === "Sandbox Tests / Web Wallet E2E (ordinary)")
  assert.equal(e2e.reused, false)
  assert.equal(e2e.runner_class, "gantry-ondemand")
  assert.equal(e2e.queue_s, 1)
  assert.equal(e2e.duration_s, 1466)
  assert.equal(e2e.cost_usd_est, Math.round((1466 / 3600) * 0.59 * 1e4) / 1e4)
})

test("the run record sums only this attempt's work", () => {
  const recs = jobRecords(run, jobs, opts)
  const r = runRecord(run, recs, { repo: opts.repo, pr: 2913, previousConclusion: "failure" })
  const fresh = recs.filter((j) => !j.reused)
  assert.deepEqual(fresh.map((j) => j.job_name).sort(), [
    "Sandbox Tests / Web Wallet E2E (ordinary)",
    "gate",
  ])
  assert.equal(
    r.runner_s,
    fresh.reduce((s, j) => s + j.duration_s, 0),
  )
  assert.equal(r.self_hosted_s, 1466)
  assert.equal(r.wall_s, 1477)
  assert.equal(r.run_attempt, 2)
  assert.equal(r.previous_conclusion, "failure")
  assert.equal(r.branch_class, "pr")
  assert.equal(r.reused_job_count, recs.length - 2)
  const withRun = withRunFields(recs, r)
  assert.ok(
    withRun.every(
      (j) => j.pr_number === 2913 && j.branch_class === "pr" && j.trigger === "pull_request",
    ),
  )
})
