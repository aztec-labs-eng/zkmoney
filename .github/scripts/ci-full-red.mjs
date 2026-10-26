// Tracks a red full-tier CI run on a long-lived branch as one open issue per branch
// (docs/ci-test-tiers.md#missed-regressions). Called from ci.yml through actions/github-script.

export const LABEL = "ci-full-red"
export const title = (branch) => `Full CI red on ${branch}`

const environmentSuites = ["postgres", "sandboxSdk", "sandboxFpc", "sandboxE2e", "sandboxFrontCore"]

/** The environment suites a plan skipped. A green run that skipped one has not retested the failure. */
export const skippedSuites = (plan) =>
  environmentSuites.filter((capability) => !plan?.capabilities?.[capability])

const shaMarker = (sha) => `<!-- ci-full-red sha=${sha} -->`

/** Every red commit an issue records, from its body and comments. */
export function failedShas(texts) {
  const shas = texts.flatMap((text) =>
    [...(text ?? "").matchAll(/<!-- ci-full-red sha=(\w+) -->/g)].map((match) => match[1]),
  )
  return [...new Set(shas)]
}

const SHOWN_COMMITS = 30

/** The comment for a red run: what failed, and the commits since the last green full run. */
export function failureComment({ runUrl, sha, failedJobs, lastGreenSha, commits }) {
  const authors = [...new Set(commits.map((c) => c.author).filter(Boolean))]
  const shown = commits.slice(-SHOWN_COMMITS)
  return [
    shaMarker(sha),
    `Full CI failed at ${sha.slice(0, 10)}: ${runUrl}`,
    "",
    `Failed jobs: ${
      failedJobs.length ? failedJobs.map((j) => `\`${j}\``).join(", ") : "none recorded"
    }.`,
    "",
    lastGreenSha
      ? `Commits since the last green full run (${lastGreenSha.slice(0, 10)})${
          shown.length < commits.length ? `, newest ${shown.length} of ${commits.length}` : ""
        }:`
      : "No green full run found in the recent history; the range is unknown.",
    ...shown.map((c) => `- ${c.sha.slice(0, 10)} ${c.message}${c.author ? ` (@${c.author})` : ""}`),
    "",
    authors.length
      ? `Triage owners: ${authors
          .map((a) => `@${a}`)
          .join(" ")}. Fix or revert within one working day.`
      : "Triage owner: the next person to merge. Fix or revert within one working day.",
  ].join("\n")
}

async function lastGreenFullSha({ github, owner, repo, branch, before }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    owner,
    repo,
    workflow_id: "ci.yml",
    branch,
    status: "success",
    per_page: 50,
  })
  // A push run plans only its diff, and a manual dispatch may pick the `pr` tier. Only the nightly
  // dispatch, which ci-nightly.yml sends as github-actions, always runs the complete inventory.
  const run = data.workflow_runs.find(
    (r) =>
      r.event === "workflow_dispatch" &&
      r.triggering_actor?.login === "github-actions[bot]" &&
      r.created_at < before,
  )
  return run?.head_sha
}

export async function report({ github, context, core, conclusion, plan }) {
  const { owner, repo } = context.repo
  const branch = context.ref.replace("refs/heads/", "")
  const runUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`
  const open = (
    await github.rest.issues.listForRepo({
      owner,
      repo,
      state: "open",
      labels: LABEL,
      per_page: 100,
    })
  ).data.find((issue) => issue.title === title(branch))

  if (conclusion === "success") {
    if (!open) return
    const skipped = skippedSuites(plan)
    if (skipped.length) {
      core.info(`Keeping #${open.number} open: this run skipped ${skipped.join(", ")}`)
      return
    }
    // A nightly run can finish green on a commit older than a red push that came after it.
    const comments = await github.paginate(github.rest.issues.listComments, {
      owner,
      repo,
      issue_number: open.number,
      per_page: 100,
    })
    for (const failed of failedShas([open.body, ...comments.map((c) => c.body)])) {
      if (failed === context.sha) continue
      const { data } = await github.rest.repos.compareCommitsWithBasehead({
        owner,
        repo,
        basehead: `${failed}...${context.sha}`,
      })
      if (data.status !== "ahead") {
        core.info(`Keeping #${open.number} open: ${context.sha} does not contain ${failed}`)
        return
      }
    }
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: open.number,
      body: `Full CI is green again at ${context.sha.slice(0, 10)}: ${runUrl}`,
    })
    await github.rest.issues.update({ owner, repo, issue_number: open.number, state: "closed" })
    core.info(`Closed #${open.number}`)
    return
  }

  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
    owner,
    repo,
    run_id: context.runId,
    per_page: 100,
  })
  const failedJobs = jobs
    .filter((j) => j.conclusion === "failure" && j.name !== "gate" && !j.name.endsWith("/ gate"))
    .map((j) => j.name)
  const { data: run } = await github.rest.actions.getWorkflowRun({
    owner,
    repo,
    run_id: context.runId,
  })
  const lastGreenSha = await lastGreenFullSha({
    github,
    owner,
    repo,
    branch,
    before: run.created_at,
  })
  let commits = []
  if (lastGreenSha) {
    const { data } = await github.rest.repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${lastGreenSha}...${context.sha}`,
    })
    commits = data.commits.map((c) => ({
      sha: c.sha,
      message: c.commit.message.split("\n")[0],
      author: c.author?.login,
    }))
  }
  const body = failureComment({ runUrl, sha: context.sha, failedJobs, lastGreenSha, commits })

  if (open) {
    await github.rest.issues.createComment({ owner, repo, issue_number: open.number, body })
    core.info(`Commented on #${open.number}`)
    return
  }
  try {
    await github.rest.issues.getLabel({ owner, repo, name: LABEL })
  } catch {
    try {
      await github.rest.issues.createLabel({ owner, repo, name: LABEL, color: "b60205" })
    } catch (error) {
      // The other branch's reporter created it first.
      if (error.status !== 422) throw error
    }
  }
  const { data: issue } = await github.rest.issues.create({
    owner,
    repo,
    title: title(branch),
    labels: [LABEL],
    body,
  })
  core.info(`Opened #${issue.number}`)
}
