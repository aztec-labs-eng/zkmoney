// Cancels a pull request's CI run once package checks fail, so the sandbox tier stops spending.
// GitHub has no per-job cancel, so the whole run stops. The gate then reads cancelled, never green.

export const OPT_OUT_LABEL = "ci-no-fail-fast"
export const PACKAGE_JOB_PREFIX = "Package Tasks /"
export const SELF_JOB_NAME = "Cancel on package failure"
const GATE_JOB_NAME = "gate"

export function decide({ eventName, labels, jobs }) {
  if (eventName !== "pull_request")
    return { cancel: false, reason: `${eventName} runs never fail fast` }
  if (labels.includes(OPT_OUT_LABEL))
    return { cancel: false, reason: `the PR has the ${OPT_OUT_LABEL} label` }
  const failing = jobs.filter(
    ({ name, conclusion }) =>
      name.startsWith(PACKAGE_JOB_PREFIX) && ["failure", "timed_out"].includes(conclusion),
  )
  if (failing.length === 0) return { cancel: false, reason: "no package job failed" }
  const remaining = jobs.filter(
    ({ name, status }) =>
      status !== "completed" && name !== SELF_JOB_NAME && name !== GATE_JOB_NAME,
  )
  if (remaining.length === 0) return { cancel: false, reason: "no other job is still running" }
  return { cancel: true, failing, remaining }
}

export function summaryMarkdown({ failing, remaining }) {
  return [
    "### CI run cancelled: package checks failed",
    "",
    `Package checks failed, so this run cancelled ${remaining.length} remaining job(s) to save runner time.`,
    "The cancelled jobs did not fail. Fix these jobs first:",
    "",
    ...failing.map(({ name, html_url: url }) => `- [${name}](${url})`),
    "",
    `To get every job's result anyway, add the \`${OPT_OUT_LABEL}\` label and re-run the failed jobs.`,
    "",
  ].join("\n")
}

export async function failFast({ github, context, core }) {
  const { owner, repo } = context.repo
  const labels =
    context.eventName === "pull_request"
      ? (
          await github.rest.issues.listLabelsOnIssue({
            owner,
            repo,
            issue_number: context.payload.pull_request.number,
            per_page: 100,
          })
        ).data.map(({ name }) => name)
      : []
  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt, {
    owner,
    repo,
    run_id: context.runId,
    attempt_number: Number(process.env.GITHUB_RUN_ATTEMPT ?? 1),
    per_page: 100,
  })

  const decision = decide({ eventName: context.eventName, labels, jobs })
  if (!decision.cancel) {
    core.info(`Not cancelling: ${decision.reason}`)
    return decision
  }
  // The summary goes first: cancelling the run also stops this job.
  await core.summary.addRaw(summaryMarkdown(decision)).write()
  try {
    await github.rest.actions.cancelWorkflowRun({ owner, repo, run_id: context.runId })
  } catch (error) {
    // A fork PR's token cannot cancel. The run then finishes as usual.
    core.warning(`Could not cancel the run: ${error.message}`)
  }
  return decision
}
