import assert from "node:assert/strict"
import { test } from "node:test"
import { digest, shipped } from "./deploy-digest.mjs"

const REPO = "aztec-labs-eng/zkmoney"
const REPO_URL = `https://github.com/${REPO}`
const sha = (c) => c.repeat(40)
const RUN_URL = `${REPO_URL}/actions/runs/9`
const WALLET_URL = "https://wallet.dev.zk.money"
/** The link a message ends with. */
const lastLink = (text) =>
  text
    .split("\n")
    .at(-1)
    .match(/<([^|>]+)>$/)?.[1]
const run = (fields = {}) => ({
  id: 9,
  workflow_id: 7,
  head_sha: sha("d"),
  event: "schedule",
  run_attempt: 1,
  run_started_at: "2026-12-12T03:02:39Z",
  html_url: RUN_URL,
  ...fields,
})

/** Commits that each build on the one before, ending at sha("d"), oldest first. */
function line(...messages) {
  const shas = messages.map((_, i) => (i === messages.length - 1 ? sha("d") : sha(String(i + 1))))
  return messages.map((message, i) => ({
    sha: shas[i],
    parents: i === 0 ? [{ sha: sha("a") }] : [{ sha: shas[i - 1] }],
    commit: { message },
  }))
}

const bullets = (text) => text.split("\n").filter((l) => l.startsWith("• "))

test("lists what shipped by section, linking each PR, the range and the wallet", () => {
  const text = digest({
    repoUrl: REPO_URL,
    walletUrl: WALLET_URL,
    target: "dev",
    run: run(),
    previous: sha("a"),
    commits: line(
      "refactor(core): tidy (#5)",
      "fix(sdk): <x> & y (#4)",
      "feat!: drop a thing (#6)",
      "Bump the lockfile (#7)",
      "hotfix pushed to main",
      "feat(sdk): z (#3)",
    ),
  })
  const [header, range] = text.split("\n")
  assert.equal(lastLink(text), WALLET_URL)
  assert.ok(header.startsWith(`*<${RUN_URL}|`), header)
  assert.match(header, /5 PRs, 1 direct commit/)
  assert.ok(range.startsWith(`<${REPO_URL}/compare/${sha("a")}...${sha("d")}|`), range)
  assert.deepEqual(
    text.split("\n").filter((l) => l.startsWith("*") && l !== header),
    ["*Features (2)*", "*Fixes (1)*", "*Other (2)*", "*Direct commits (1)*"],
  )
  assert.deepEqual(bullets(text), [
    `• <${REPO_URL}/pull/6|#6> feat!: drop a thing`,
    `• <${REPO_URL}/pull/3|#3> feat(sdk): z`,
    `• <${REPO_URL}/pull/4|#4> fix(sdk): &lt;x&gt; &amp; y`,
    `• <${REPO_URL}/pull/5|#5> refactor(core): tidy`,
    `• <${REPO_URL}/pull/7|#7> Bump the lockfile`,
    `• <${REPO_URL}/commit/${sha("5")}|5555555> hotfix pushed to main`,
  ])
})

test("counts a PR merged with a merge commit once, under its PR title", () => {
  const commits = [
    { sha: sha("1"), parents: [{ sha: sha("a") }], commit: { message: "fix: before (#1)" } },
    { sha: sha("2"), parents: [{ sha: sha("a") }], commit: { message: "wip on the branch" } },
    {
      sha: sha("d"),
      parents: [{ sha: sha("1") }, { sha: sha("2") }],
      commit: {
        message: "Merge pull request #12 from aztec-labs-eng/topic\n\nfeat(sdk): the topic",
      },
    },
  ]
  const text = digest({
    repoUrl: REPO_URL,
    walletUrl: WALLET_URL,
    target: "dev",
    run: run(),
    previous: sha("a"),
    commits,
  })
  assert.deepEqual(bullets(text), [
    `• <${REPO_URL}/pull/12|#12> feat(sdk): the topic`,
    `• <${REPO_URL}/pull/1|#1> fix: before`,
  ])
})

test("lists at most maxLines entries and links the compare view for the rest", () => {
  const commits = line("fix: a (#1)", "fix: b (#2)", "chore: c (#3)", "fix: d (#4)")
  const text = digest({
    repoUrl: REPO_URL,
    walletUrl: WALLET_URL,
    target: "staging",
    run: run(),
    previous: sha("a"),
    commits,
    maxLines: 2,
  })
  assert.equal(bullets(text).length, 2)
  assert.ok(text.includes("*Fixes (3)*"))
  assert.ok(!text.includes("*Other"))
  assert.ok(
    text.includes(`more in the <${REPO_URL}/compare/${sha("a")}...${sha("d")}|compare view>`),
  )
})

test("names a rerun's attempt, and links a first deploy's run without a range", () => {
  const rerun = digest({
    repoUrl: REPO_URL,
    walletUrl: WALLET_URL,
    target: "staging",
    run: run({ event: "workflow_dispatch", run_attempt: 2 }),
    previous: sha("a"),
    commits: line("fix: x (#1)"),
  })
  assert.match(rerun.split("\n")[1], /, attempt 2$/)

  const first = digest({
    repoUrl: REPO_URL,
    walletUrl: WALLET_URL,
    target: "staging",
    run: run(),
    previous: null,
    commits: [],
  })
  assert.ok(first.startsWith(`*<${RUN_URL}|`))
  assert.ok(first.includes("ddddddd"))
  assert.ok(!first.includes("/compare/"))
  assert.equal(lastLink(first), WALLET_URL)
})

test("posts nothing when the deploy shipped nothing new", () => {
  assert.equal(
    digest({
      repoUrl: REPO_URL,
      walletUrl: WALLET_URL,
      target: "dev",
      run: run(),
      previous: sha("d"),
      commits: [],
    }),
    null,
  )
})

/** A GitHub API that answers each path from routes, and fails on any other path. */
const github = (routes) => async (path) => {
  if (!(path in routes)) throw new Error(`unexpected GET ${path}`)
  return routes[path]
}

const RUN_PATH = `/repos/${REPO}/actions/runs/9`
const RUNS_PATH = `/repos/${REPO}/actions/workflows/7/runs?branch=main&status=success&per_page=10`
const comparePath = (from, page) =>
  `/repos/${REPO}/compare/${from}...${sha("d")}?per_page=100&page=${page}`

test("compares with the run that finished last before this one, reading every page", async () => {
  const get = github({
    [RUN_PATH]: run(),
    [RUNS_PATH]: {
      workflow_runs: [
        { id: 9, head_sha: sha("d"), updated_at: "2026-12-12T03:30:00Z" },
        { id: 8, head_sha: sha("b"), updated_at: "2026-12-11T03:30:00Z" },
        { id: 7, head_sha: sha("a"), updated_at: "2026-12-11T09:00:00Z" },
      ],
    },
    [comparePath(sha("a"), 1)]: {
      total_commits: 101,
      commits: Array.from({ length: 100 }, (_, i) => ({ sha: String(i) })),
    },
    [comparePath(sha("a"), 2)]: { total_commits: 101, commits: [{ sha: "100" }] },
  })
  const { previous, commits } = await shipped(get, REPO, 9)
  assert.equal(previous, sha("a"))
  assert.equal(commits.length, 101)
})

test("reads no commits without an earlier success or when it deployed the same commit", async () => {
  const cases = [
    { runs: [{ id: 9, head_sha: sha("d"), updated_at: "2026-12-12T03:30:00Z" }], previous: null },
    {
      runs: [{ id: 8, head_sha: sha("d"), updated_at: "2026-12-11T03:30:00Z" }],
      previous: sha("d"),
    },
  ]
  for (const { runs, previous } of cases) {
    const get = github({ [RUN_PATH]: run(), [RUNS_PATH]: { workflow_runs: runs } })
    assert.deepEqual(await shipped(get, REPO, 9), { run: run(), previous, commits: [] })
  }
})
