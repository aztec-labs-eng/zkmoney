// Record shaping over a real "re-run failed jobs" attempt (run 40140355446, attempt 2, PR #2913).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

import {
  jobRecords,
  needsPrLookup,
  prMergedRecord,
  resolvePr,
  runRecord,
  runnerLost,
} from "../src/records.mjs"

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8"))
const run = fixture("run-attempt-2.json")
const { jobs } = fixture("jobs-attempt-2.json")
const commitPulls = fixture("commit-pulls.json")
const opts = { repo: "aztec-labs-eng/obsidion-wallet", pr: 2913 }

test("a PR run with no pull_requests resolves its PR from the commit", () => {
  assert.equal(needsPrLookup(run), true)
  assert.equal(resolvePr(run, commitPulls), 2913)
  assert.equal(resolvePr({ ...run, pull_requests: [{ number: 7 }] }, null), 7)
  assert.equal(resolvePr({ ...run, event: "push" }, commitPulls), null)
  assert.equal(needsPrLookup({ event: "push", head_branch: "next", pull_requests: [] }), false)
  assert.equal(needsPrLookup({ event: "pull_request", head_branch: "v6", pull_requests: [] }), true)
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
  assert.equal(e2e.pr_number, 2913)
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
})

test("a lost runner is told apart from a test failure", () => {
  const lost = fixture("annotations-lost-runner.json")
  assert.equal(runnerLost(lost), true)
  assert.equal(
    runnerLost([{ annotation_level: "failure", message: "Process completed with exit code 1." }]),
    false,
  )
  assert.equal(runnerLost([{ ...lost[0], annotation_level: "warning" }]), false)

  const e2e = jobs.find((j) => j.name === "Sandbox Tests / Web Wallet E2E (ordinary)")
  const failed = { ...e2e, conclusion: "failure" }
  const annotations = new Map([[e2e.id, lost]])
  assert.equal(jobRecords(run, [failed], { ...opts, annotations })[0].runner_lost, true)
  assert.equal(jobRecords(run, [failed], opts)[0].runner_lost, false)
})

test("a merged PR's code lines leave out lockfiles", () => {
  const pr = {
    number: 3931,
    base: { ref: "main" },
    user: { login: "octocat" },
    created_at: "2026-11-12T16:21:52Z",
    merged_at: "2026-11-12T17:21:52Z",
    commits: 2,
    changed_files: 3,
    additions: 1210,
    deletions: 905,
  }
  const files = [
    { filename: "pnpm-lock.yaml", additions: 1200, deletions: 900 },
    { filename: "packages/web-wallet/src/lock.ts", additions: 8, deletions: 5 },
    { filename: "iac/lambda/package-lock.json", additions: 2, deletions: 0 },
  ]
  const r = prMergedRecord(pr, files, { repo: opts.repo })
  assert.equal(r.event, "pr.merged")
  assert.equal(r.pr_number, 3931)
  assert.equal(r.base_branch, "main")
  assert.equal(r.open_s, 3600)
  assert.deepEqual([r.additions, r.deletions], [1210, 905])
  assert.deepEqual([r.code_additions, r.code_deletions], [8, 5])
})
