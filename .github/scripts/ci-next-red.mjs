// Re-runs the failed jobs of a red `CI` push run on `next` once, then tracks a second failure as one
// open issue. Called from ci-next-red.yml through actions/github-script.

export const LABEL = "ci-next-red"
export const TITLE = "CI red on next"
const BRANCH = "next"
const SHOWN_COMMITS = 30

/** What to do for a completed CI run: "rerun", "report", "close", or null. */
export function action(run) {
  if (run.head_branch !== BRANCH || run.event !== "push" || run.run_attempt > 2) return null
  if (run.conclusion === "success") return "close"
  if (run.conclusion !== "failure") return null
  return run.run_attempt === 1 ? "rerun" : "report"
}

const marker = (record) => `<!-- ${LABEL} ${JSON.stringify(record)} -->`

/** Every red run an issue records, from its body and comments. */
export function redRecords(texts) {
  return texts.flatMap((text) =>
    [...(text ?? "").matchAll(new RegExp(`<!-- ${LABEL} (\\{.*?\\}) -->`, "g"))].map((m) =>
      JSON.parse(m[1]),
    ),
  )
}

export const failedJobs = (jobs) =>
  jobs
    .filter((j) => j.conclusion === "failure" && j.name !== "gate" && !j.name.endsWith("/ gate"))
    .map((j) => j.name)

/** The commits that landed on `next` itself, oldest first, and whether the walk reached the green base. */
export function mergedCommits(compare, headSha, baseSha) {
  const bySha = new Map(compare.commits.map((c) => [c.sha, c]))
  const chain = []
  let sha = headSha
  while (bySha.has(sha)) {
    chain.push(bySha.get(sha))
    sha = bySha.get(sha).parents[0]?.sha
  }
  return { commits: chain.reverse(), complete: sha === baseSha }
}

export function failureBody({ run, jobs, lastGreenSha, commits, complete, mergedBy }) {
  const shown = commits.slice(-SHOWN_COMMITS)
  const author = (c) => c.author?.login ?? c.commit.author?.name
  let range = "No green `next` push run found in the recent history. The range is unknown."
  if (lastGreenSha) {
    const partial = shown.length < commits.length || !complete
    range = `Commits on \`next\` since the last green run (${lastGreenSha.slice(0, 10)})${
      partial ? ", incomplete" : ""
    }:`
  }
  return [
    marker({ sha: run.head_sha, jobs }),
    `CI failed twice on \`next\` at ${run.head_sha}: ${run.html_url}`,
    "",
    `Failed jobs: ${jobs.length ? jobs.map((j) => `\`${j}\``).join(", ") : "none recorded"}.`,
    "",
    range,
    ...shown.map(
      (c) =>
        `- ${c.sha.slice(0, 10)} ${c.commit.message.split("\n")[0]} (${author(c) ?? "unknown"})`,
    ),
    "",
    mergedBy
      ? `Suggested owner: @${mergedBy}, who merged the first new commit. Fix or revert within 1 hour.`
      : "Suggested owner: unknown. The next person to merge owns it. Fix or revert within 1 hour.",
  ].join("\n")
}

async function findOpenIssue({ github, owner, repo }) {
  const { data } = await github.rest.issues.listForRepo({
    owner,
    repo,
    state: "open",
    labels: LABEL,
    per_page: 100,
  })
  return data.find((issue) => issue.title === TITLE)
}

const listJobs = ({ github, owner, repo, run }) =>
  github.paginate(github.rest.actions.listJobsForWorkflowRun, {
    owner,
    repo,
    run_id: run.id,
    filter: "latest",
    per_page: 100,
  })

async function rerun({ github, core, owner, repo, run }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    owner,
    repo,
    workflow_id: run.workflow_id,
    branch: BRANCH,
    event: "push",
    per_page: 1,
  })
  // A re-run joins ci.yml's concurrency group and would cancel the newer push run.
  const latest = data.workflow_runs[0]
  if (latest && latest.id !== run.id) {
    core.info(`Not re-running ${run.id}: newer push run ${latest.id} supersedes it`)
    return
  }
  await github.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: run.id })
  core.info(`Re-ran the failed jobs of ${run.id}`)
}

async function mergerOf({ github, owner, repo, sha }) {
  const { data: pulls } = await github.rest.repos.listPullRequestsAssociatedWithCommit({
    owner,
    repo,
    commit_sha: sha,
  })
  const merged = pulls.find((p) => p.merged_at && p.base.ref === BRANCH)
  if (!merged) return undefined
  const { data: pull } = await github.rest.pulls.get({ owner, repo, pull_number: merged.number })
  return pull.merged_by?.login
}

async function report({ github, core, owner, repo, run }) {
  const jobs = failedJobs(await listJobs({ github, owner, repo, run }))
  const { data: runs } = await github.rest.actions.listWorkflowRuns({
    owner,
    repo,
    workflow_id: run.workflow_id,
    branch: BRANCH,
    event: "push",
    status: "success",
    created: `<${run.created_at}`,
    per_page: 1,
  })
  const lastGreenSha = runs.workflow_runs[0]?.head_sha
  let commits = []
  let complete = false
  let mergedBy
  if (lastGreenSha) {
    const { data } = await github.rest.repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${lastGreenSha}...${run.head_sha}`,
    })
    ;({ commits, complete } = mergedCommits(data, run.head_sha, lastGreenSha))
    if (commits.length) {
      mergedBy =
        (await mergerOf({ github, owner, repo, sha: commits[0].sha })) ?? commits[0].author?.login
    }
  }
  const body = failureBody({ run, jobs, lastGreenSha, commits, complete, mergedBy })

  const open = await findOpenIssue({ github, owner, repo })
  if (open) {
    await github.rest.issues.createComment({ owner, repo, issue_number: open.number, body })
    core.info(`Commented on #${open.number}`)
    return
  }
  try {
    await github.rest.issues.getLabel({ owner, repo, name: LABEL })
  } catch (error) {
    if (error.status !== 404) throw error
    await github.rest.issues.createLabel({ owner, repo, name: LABEL, color: "b60205" })
  }
  const { data: issue } = await github.rest.issues.create({
    owner,
    repo,
    title: TITLE,
    labels: [LABEL],
    body,
  })
  core.info(`Opened #${issue.number}`)
}

async function close({ github, core, owner, repo, run }) {
  const open = await findOpenIssue({ github, owner, repo })
  if (!open) return
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: open.number,
    per_page: 100,
  })
  const records = redRecords([open.body, ...comments.map((c) => c.body)])
  for (const sha of new Set(records.map((r) => r.sha))) {
    if (sha === run.head_sha) continue
    const { data } = await github.rest.repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${sha}...${run.head_sha}`,
    })
    if (data.status !== "ahead") {
      core.info(`Keeping #${open.number} open: ${run.head_sha} does not contain ${sha}`)
      return
    }
  }
  // A push run plans only its pushed range, so it may skip the job that failed.
  const passed = new Set(
    (await listJobs({ github, owner, repo, run }))
      .filter((j) => j.conclusion === "success")
      .map((j) => j.name),
  )
  const untested = [...new Set(records.flatMap((r) => r.jobs))].filter((name) => !passed.has(name))
  if (untested.length) {
    core.info(`Keeping #${open.number} open: ${run.id} did not pass ${untested.join(", ")}`)
    return
  }
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: open.number,
    body: `CI is green on \`next\` again at ${run.head_sha.slice(0, 10)}: ${run.html_url}`,
  })
  await github.rest.issues.update({ owner, repo, issue_number: open.number, state: "closed" })
  core.info(`Closed #${open.number}`)
}

export async function handle({ github, context, core }) {
  const run = context.payload.workflow_run
  const { owner, repo } = context.repo
  const step = { rerun, report, close }[action(run)]
  if (!step) {
    core.info(
      `Nothing to do for run ${run.id} attempt ${run.run_attempt} (${run.event}, ${run.conclusion})`,
    )
    return
  }
  await step({ github, core, owner, repo, run })
}
