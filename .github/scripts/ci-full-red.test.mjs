import assert from "node:assert/strict"
import { test } from "node:test"
import { failedShas, failureComment, report, title } from "./ci-full-red.mjs"

const context = {
  repo: { owner: "o", repo: "r" },
  ref: "refs/heads/next",
  serverUrl: "https://github.com",
  runId: 7,
  sha: "c".repeat(40),
}

function fakeGithub({
  openIssue,
  jobs = [],
  greenRuns = [],
  commits = [],
  comments = [],
  status = "ahead",
}) {
  const calls = []
  const record =
    (name, result = {}) =>
    async (args) => {
      calls.push([name, args])
      return { data: typeof result === "function" ? result(args) : result }
    }
  const github = {
    calls,
    paginate: async (fn, args) => (await fn(args)).data,
    rest: {
      issues: {
        listForRepo: record("listForRepo", openIssue ? [openIssue] : []),
        createComment: record("createComment"),
        listComments: record("listComments", comments),
        update: record("update"),
        getLabel: record("getLabel"),
        createLabel: record("createLabel"),
        create: record("create", { number: 9 }),
      },
      actions: {
        listJobsForWorkflowRun: record("listJobs", jobs),
        getWorkflowRun: record("getWorkflowRun", { created_at: "2026-10-25T03:00:00Z" }),
        listWorkflowRuns: record("listWorkflowRuns", { workflow_runs: greenRuns }),
      },
      repos: { compareCommitsWithBasehead: record("compare", { commits, status }) },
    },
  }
  return github
}
const core = { info() {} }

test("a red run opens one issue naming failed jobs and the commit authors", async () => {
  const github = fakeGithub({
    jobs: [
      { name: "Sandbox Tests / Web Wallet E2E (expiry)", conclusion: "failure" },
      { name: "gate", conclusion: "failure" },
      { name: "Plan package tasks", conclusion: "success" },
    ],
    greenRuns: [
      { event: "pull_request", head_sha: "p".repeat(40), created_at: "2026-10-24T00:00:00Z" },
      { event: "push", head_sha: "f".repeat(40), created_at: "2026-10-24T00:00:00Z" },
      {
        event: "workflow_dispatch",
        triggering_actor: { login: "dev" },
        head_sha: "e".repeat(40),
        created_at: "2026-10-24T00:00:00Z",
      },
      {
        event: "workflow_dispatch",
        triggering_actor: { login: "github-actions[bot]" },
        head_sha: "a".repeat(40),
        created_at: "2026-10-24T00:00:00Z",
      },
    ],
    commits: [
      { sha: "b".repeat(40), commit: { message: "feat: x\n\nbody" }, author: { login: "dev" } },
    ],
  })
  await report({ github, context, core, conclusion: "failure" })
  const [, created] = github.calls.find(([name]) => name === "create")
  assert.equal(created.title, title("next"))
  assert.match(created.body, /`Sandbox Tests \/ Web Wallet E2E \(expiry\)`\./)
  assert.doesNotMatch(created.body, /`gate`/)
  assert.match(created.body, /since the last green full run \(aaaaaaaaaa\)/)
  assert.match(created.body, /Triage owners: @dev\./)
  assert.ok(
    github.calls.some(([name, args]) => name === "compare" && args.basehead.startsWith("a")),
  )
})

test("a second red run comments on the open issue", async () => {
  const github = fakeGithub({ openIssue: { number: 3, title: title("next") } })
  await report({ github, context, core, conclusion: "failure" })
  assert.ok(
    github.calls.some(([name, args]) => name === "createComment" && args.issue_number === 3),
  )
  assert.ok(!github.calls.some(([name]) => name === "create"))
})

const complete = {
  capabilities: {
    postgres: true,
    sandboxSdk: true,
    sandboxFpc: true,
    sandboxE2e: true,
    sandboxFrontCore: true,
  },
}

test("a green run closes the open issue and is silent otherwise", async () => {
  const open = fakeGithub({ openIssue: { number: 3, title: title("next") } })
  await report({ github: open, context, core, conclusion: "success", plan: complete })
  assert.ok(open.calls.some(([name, args]) => name === "update" && args.state === "closed"))

  const none = fakeGithub({ openIssue: { number: 4, title: title("v6") } })
  await report({ github: none, context, core, conclusion: "success", plan: complete })
  assert.deepEqual(
    none.calls.map(([name]) => name),
    ["listForRepo"],
  )
})

test("an unknown range still names the run", () => {
  const body = failureComment({ runUrl: "u", sha: "d".repeat(40), failedJobs: [], commits: [] })
  assert.match(body, /range is unknown/)
  assert.match(body, /none recorded/)
})

test("a green run that skipped an environment suite keeps the issue open", async () => {
  for (const plan of [
    { capabilities: { ...complete.capabilities, sandboxE2e: false } },
    undefined,
  ]) {
    const github = fakeGithub({ openIssue: { number: 3, title: title("next") } })
    await report({ github, context, core, conclusion: "success", plan })
    assert.ok(!github.calls.some(([name]) => name === "update" || name === "createComment"))
  }
})

test("a green run closes the issue only when it contains every red commit", async () => {
  const red = (sha) => failureComment({ runUrl: "u", sha, failedJobs: [], commits: [] })
  const [b, a] = ["b".repeat(40), "a".repeat(40)]
  assert.deepEqual(failedShas(["x", red(b), red(a), red(b)]), [b, a])
  for (const [status, closes] of [
    ["ahead", true],
    ["behind", false],
    ["diverged", false],
  ]) {
    const github = fakeGithub({
      openIssue: { number: 3, title: title("next"), body: "old" },
      comments: [{ body: red(b) }],
      status,
    })
    await report({ github, context, core, conclusion: "success", plan: complete })
    assert.equal(
      github.calls.some(([name]) => name === "update"),
      closes,
      status,
    )
  }
  // A rerun of an older red commit that passes does not clear a newer red commit.
  const rerun = fakeGithub({
    openIssue: { number: 3, title: title("next"), body: red(context.sha) },
    comments: [{ body: red(b) }],
    status: "behind",
  })
  await report({ github: rerun, context, core, conclusion: "success", plan: complete })
  assert.ok(!rerun.calls.some(([name]) => name === "update"))
})

test("a long range names every author but lists the newest commits", () => {
  const commits = Array.from({ length: 35 }, (_, i) => ({
    sha: String(i).padStart(40, "0"),
    message: `c${i}`,
    author: `dev${i}`,
  }))
  const body = failureComment({
    runUrl: "u",
    sha: "d".repeat(40),
    failedJobs: [],
    lastGreenSha: "a".repeat(40),
    commits,
  })
  assert.match(body, /newest 30 of 35/)
  assert.match(body, /@dev0 /)
  assert.doesNotMatch(body, /- 0{40}/)
})
