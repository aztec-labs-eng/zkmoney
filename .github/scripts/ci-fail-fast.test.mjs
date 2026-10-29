import assert from "node:assert/strict"
import { test } from "node:test"

import { OPT_OUT_LABEL, SELF_JOB_NAME, decide, failFast, summaryMarkdown } from "./ci-fail-fast.mjs"

const job = (name, status, conclusion = null) => ({
  name,
  status,
  conclusion,
  html_url: `https://github.com/o/r/actions/runs/1/job/${name.length}`,
})
const failedRun = [
  job("Plan package tasks", "completed", "success"),
  job("Package Tasks / Declared package tasks", "completed", "failure"),
  job("Package Tasks / Repository invariants", "completed", "success"),
  job("Sandbox Tests / Web Wallet E2E (ordinary)", "in_progress"),
  job(SELF_JOB_NAME, "in_progress"),
  job("gate", "queued"),
]

test("a pull request run cancels when a package job fails and other jobs still run", () => {
  const decision = decide({ eventName: "pull_request", labels: [], jobs: failedRun })
  assert.equal(decision.cancel, true)
  assert.deepEqual(
    decision.failing.map(({ name }) => name),
    ["Package Tasks / Declared package tasks"],
  )
  assert.deepEqual(
    decision.remaining.map(({ name }) => name),
    ["Sandbox Tests / Web Wallet E2E (ordinary)"],
  )
})

test("a timed-out package job cancels like a failed one", () => {
  const jobs = failedRun.map((j) =>
    j.conclusion === "failure" ? { ...j, conclusion: "timed_out" } : j,
  )
  assert.equal(decide({ eventName: "pull_request", labels: [], jobs }).cancel, true)
})

test("pushes, schedules, merge queue and manual runs never cancel", () => {
  for (const eventName of ["push", "schedule", "merge_group", "workflow_dispatch"]) {
    assert.equal(decide({ eventName, labels: [], jobs: failedRun }).cancel, false, eventName)
  }
})

test("the opt-out label keeps the run going", () => {
  const decision = decide({ eventName: "pull_request", labels: [OPT_OUT_LABEL], jobs: failedRun })
  assert.equal(decision.cancel, false)
  assert.match(decision.reason, /ci-no-fail-fast/)
})

test("nothing cancels without a failed package job or with nothing left to stop", () => {
  const passing = failedRun.map((j) =>
    j.conclusion === "failure" ? { ...j, conclusion: "success" } : j,
  )
  assert.equal(decide({ eventName: "pull_request", labels: [], jobs: passing }).cancel, false)
  const finished = failedRun.filter(({ name }) => !name.startsWith("Sandbox"))
  assert.equal(decide({ eventName: "pull_request", labels: [], jobs: finished }).cancel, false)
})

test("the summary links each failing job and names the opt-out", () => {
  const text = summaryMarkdown(decide({ eventName: "pull_request", labels: [], jobs: failedRun }))
  assert.match(text, /cancelled: package checks failed/)
  assert.match(
    text,
    /\[Package Tasks \/ Declared package tasks\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/1\/job\/\d+\)/,
  )
  assert.match(text, /ci-no-fail-fast/)
})

function fakes({ eventName = "pull_request", labels = [], cancelError } = {}) {
  const calls = []
  const github = {
    paginate: async (_method, params) => {
      calls.push(["jobs", params.run_id, params.attempt_number])
      return failedRun
    },
    rest: {
      issues: {
        listLabelsOnIssue: async ({ issue_number }) => {
          calls.push(["labels", issue_number])
          return { data: labels.map((name) => ({ name })) }
        },
      },
      actions: {
        listJobsForWorkflowRunAttempt: () => {},
        cancelWorkflowRun: async ({ run_id }) => {
          calls.push(["cancel", run_id])
          if (cancelError) throw new Error(cancelError)
        },
      },
    },
  }
  const core = {
    info: (m) => calls.push(["info", m]),
    warning: (m) => calls.push(["warning", m]),
    summary: { addRaw: (text) => ({ write: async () => calls.push(["summary", text]) }) },
  }
  const context = {
    eventName,
    runId: 42,
    repo: { owner: "o", repo: "r" },
    payload: eventName === "pull_request" ? { pull_request: { number: 7 } } : {},
  }
  return { github, core, context, calls }
}

test("failFast writes the summary before it cancels the run", async () => {
  const { calls, ...deps } = fakes()
  await failFast(deps)
  assert.deepEqual(
    calls.map(([kind]) => kind),
    ["labels", "jobs", "summary", "cancel"],
  )
  assert.deepEqual(calls.at(-1), ["cancel", 42])
})

test("failFast reads labels live, so a re-run honors a label added later", async () => {
  const { calls, ...deps } = fakes({ labels: [OPT_OUT_LABEL] })
  await failFast(deps)
  assert.ok(!calls.some(([kind]) => kind === "cancel"))
})

test("failFast never cancels a push run and survives a refused cancel", async () => {
  const push = fakes({ eventName: "push" })
  await failFast(push)
  assert.ok(!push.calls.some(([kind]) => kind === "cancel" || kind === "labels"))

  const refused = fakes({ cancelError: "Resource not accessible by integration" })
  await failFast(refused)
  assert.match(refused.calls.at(-1)[1], /Could not cancel/)
})
