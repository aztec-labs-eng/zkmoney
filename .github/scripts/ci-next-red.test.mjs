import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  action,
  failedJobs,
  failureBody,
  handle,
  LABEL,
  mergedCommits,
  redRecords,
  TITLE,
} from "./ci-next-red.mjs"

// Recorded from aztec-labs-eng/obsidion-wallet: red run 40372878983 and the green run before it.
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/ci-next-red/${name}.json`, import.meta.url), "utf8"))
const failed = fixture("run-failed")
const green = fixture("run-green")
const compare = fixture("compare")

function fakeGithub({
  run,
  openIssue,
  comments = [],
  jobs,
  latestRun,
  status = "ahead",
  missingLabel = false,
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
        listComments: record("listComments", comments),
        createComment: record("createComment"),
        update: record("update"),
        getLabel: async (args) => {
          calls.push(["getLabel", args])
          if (missingLabel) throw Object.assign(new Error("Not Found"), { status: 404 })
          return { data: {} }
        },
        createLabel: record("createLabel"),
        create: record("create", { number: 9 }),
      },
      actions: {
        listJobsForWorkflowRun: record("listJobs", jobs ?? fixture("jobs-failed").jobs),
        listWorkflowRuns: record("listWorkflowRuns", (args) =>
          args.status === "success" ? fixture("runs-green") : { workflow_runs: [latestRun ?? run] },
        ),
        reRunWorkflowFailedJobs: record("reRunWorkflowFailedJobs"),
      },
      repos: {
        compareCommitsWithBasehead: record("compare", (args) =>
          args.basehead === `${green.head_sha}...${failed.head_sha}`
            ? compare
            : { status, commits: [] },
        ),
        listPullRequestsAssociatedWithCommit: record("commitPulls", fixture("commit-pulls")),
      },
      pulls: { get: record("getPull", fixture("pull")) },
    },
  }
  return github
}

const core = { info() {} }
const contextFor = (run) => ({
  repo: { owner: "aztec-labs-eng", repo: "obsidion-wallet" },
  payload: { workflow_run: run },
})
const names = (github) => github.calls.map(([name]) => name)

test("only push runs on next with attempt 1 or 2 act", () => {
  assert.equal(action(failed), "rerun")
  assert.equal(action({ ...failed, run_attempt: 2 }), "report")
  assert.equal(action({ ...failed, run_attempt: 3 }), null)
  assert.equal(action(green), "close")
  assert.equal(action({ ...green, run_attempt: 3 }), null)
  assert.equal(action({ ...failed, conclusion: "cancelled" }), null)
  assert.equal(action({ ...failed, event: "pull_request" }), null)
  assert.equal(action({ ...failed, head_branch: "v6" }), null)
})

test("a first failure re-runs its failed jobs and touches no issue", async () => {
  const github = fakeGithub({ run: failed })
  await handle({ github, context: contextFor(failed), core })
  const rerun = github.calls.find(([name]) => name === "reRunWorkflowFailedJobs")
  assert.equal(rerun[1].run_id, failed.id)
  assert.ok(!names(github).some((name) => name.startsWith("create") || name === "listForRepo"))
})

test("a first failure that a newer push run supersedes is not re-run", async () => {
  const github = fakeGithub({ run: failed, latestRun: { id: failed.id + 1 } })
  await handle({ github, context: contextFor(failed), core })
  assert.ok(!names(github).includes("reRunWorkflowFailedJobs"))
})

test("a second failure opens one issue with jobs, range, merger, and the run", async () => {
  const run = { ...failed, run_attempt: 2 }
  const github = fakeGithub({ run, missingLabel: true })
  await handle({ github, context: contextFor(run), core })
  assert.ok(names(github).includes("createLabel"))
  const [, created] = github.calls.find(([name]) => name === "create")
  assert.equal(created.title, TITLE)
  assert.deepEqual(created.labels, [LABEL])
  assert.match(created.body, /Failed jobs: `Sandbox Tests \/ Build Contracts`\./)
  assert.match(created.body, new RegExp(failed.head_sha))
  assert.match(created.body, new RegExp(failed.html_url))
  assert.match(created.body, /since the last green run \(71bf404581\):/)
  // Only the commits merged onto next, not the ones a merge brought in.
  assert.match(
    created.body,
    /- 55b09109ba Revert "v6 Integration Branch - A Fable \(#2811\)" \(#3049\) \(vezenovm\)/,
  )
  assert.match(
    created.body,
    /- a599bc1d0a perf\(web-wallet\): read each old version once .* \(Cheetah0x\)/,
  )
  assert.doesNotMatch(created.body, /3c375bb0e8/)
  assert.match(
    created.body,
    /Suggested owner: @randyquaye, who merged the first new commit\. Fix or revert within 1 hour\./,
  )
  const [, pulls] = github.calls.find(([name]) => name === "commitPulls")
  assert.ok(pulls.commit_sha.startsWith("55b09109ba"))
  assert.deepEqual(redRecords([created.body]), [
    { sha: failed.head_sha, jobs: ["Sandbox Tests / Build Contracts"] },
  ])
})

test("a second failure comments on the open issue", async () => {
  const run = { ...failed, run_attempt: 2 }
  const github = fakeGithub({ run, openIssue: { number: 3, title: TITLE } })
  await handle({ github, context: contextFor(run), core })
  assert.ok(
    github.calls.some(([name, args]) => name === "createComment" && args.issue_number === 3),
  )
  assert.ok(!names(github).includes("create"))
})

test("the first-parent walk finds the merges onto next", () => {
  const { commits, complete } = mergedCommits(compare, failed.head_sha, green.head_sha)
  assert.equal(compare.commits.length, 217)
  assert.equal(commits.length, 6)
  assert.ok(complete)
  assert.ok(
    !mergedCommits({ commits: compare.commits.slice(-3) }, failed.head_sha, green.head_sha)
      .complete,
  )
})

test("an unknown range still names the run and the deadline", () => {
  const body = failureBody({ run: failed, jobs: [], commits: [], complete: false })
  assert.match(body, /range is unknown/)
  assert.match(body, /none recorded/)
  assert.match(body, /Suggested owner: unknown.*within 1 hour/)
})

test("gate jobs are not failing jobs", () => {
  assert.deepEqual(failedJobs(fixture("jobs-failed").jobs), ["Sandbox Tests / Build Contracts"])
})

const redIssue = () => ({
  number: 3,
  title: TITLE,
  body: failureBody({
    run: failed,
    jobs: ["Sandbox Tests / Build Contracts"],
    commits: [],
    complete: false,
  }),
})
const later = { ...green, id: green.id + 1, head_sha: "c".repeat(40) }

test("a later green run that passed the failed jobs closes the issue", async () => {
  const github = fakeGithub({ run: later, openIssue: redIssue(), jobs: fixture("jobs-green").jobs })
  await handle({ github, context: contextFor(later), core })
  assert.ok(
    github.calls.some(([name, args]) => name === "createComment" && args.issue_number === 3),
  )
  assert.ok(github.calls.some(([name, args]) => name === "update" && args.state === "closed"))
})

test("a green run keeps the issue open if it skipped a failed job or lacks a red commit", async () => {
  const skipped = fixture("jobs-green").jobs.filter(
    (j) => j.name !== "Sandbox Tests / Build Contracts",
  )
  for (const [jobs, status] of [
    [skipped, "ahead"],
    [fixture("jobs-green").jobs, "behind"],
    [fixture("jobs-green").jobs, "diverged"],
  ]) {
    const github = fakeGithub({ run: later, openIssue: redIssue(), jobs, status })
    await handle({ github, context: contextFor(later), core })
    assert.ok(!names(github).includes("update"), status)
  }
})

test("a green run with no open issue does nothing else", async () => {
  const github = fakeGithub({ run: later })
  await handle({ github, context: contextFor(later), core })
  assert.deepEqual(names(github), ["listForRepo"])
})
