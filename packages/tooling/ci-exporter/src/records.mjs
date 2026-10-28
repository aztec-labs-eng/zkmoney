// Shapes GitHub Actions run and job data into the exporter's records. Pure: no network, no clock.

const LONG_LIVED = new Set(["next", "v6", "main", "alpha"])

/** @param {string[] | undefined} labels */
export function runnerClass(labels) {
  const all = (labels ?? []).join(" ")
  if (all.includes("ondemand")) return "gantry-ondemand"
  if (all.includes("gantry")) return "gantry"
  if (/\b(ubuntu|macos|windows)-/.test(all)) return "github-hosted"
  return "other"
}

/**
 * @param {{ event: string, head_branch: string | null }} run
 * @param {number | null} pr
 */
export function branchClass(run, pr) {
  if (run.event === "push" && run.head_branch && LONG_LIVED.has(run.head_branch))
    return run.head_branch
  if (pr != null) return "pr"
  return "other"
}

const seconds = (from, to) =>
  from && to ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000)) : null

/**
 * The PR a run tested. GitHub leaves `pull_requests` empty for some PR runs and for every
 * `workflow_dispatch`, so fall back to the PRs that contain the run's commit.
 */
export function resolvePr(run, commitPulls) {
  if (run.pull_requests?.length) return run.pull_requests[0].number
  if (run.event === "push" || !commitPulls?.length) return null
  const bySha = commitPulls.find((p) => p.head.sha === run.head_sha)
  const byRef = commitPulls.find((p) => p.head.ref === run.head_branch)
  return (bySha ?? byRef)?.number ?? null
}

/** Whether `resolvePr` needs the commit's PR list. */
export const needsPrLookup = (run) =>
  run.event !== "push" && !run.pull_requests?.length && !LONG_LIVED.has(run.head_branch ?? "")

/**
 * One record per job of the attempt. Skipped jobs never got a runner and are left out. A job that
 * "re-run failed jobs" carried over from an earlier attempt keeps that attempt's timestamps; it is
 * marked `reused` and its time is not counted again.
 */
export function jobRecords(run, jobs, { repo, costPerSelfHostedHour }) {
  const attemptStart = Date.parse(run.run_started_at)
  return jobs
    .filter((j) => j.conclusion !== "skipped" && j.started_at)
    .map((j) => {
      const reused = Date.parse(j.started_at) < attemptStart
      const cls = runnerClass(j.labels)
      const duration = reused ? 0 : seconds(j.started_at, j.completed_at) ?? 0
      return {
        event: "ci.job",
        repo,
        workflow: run.name,
        run_id: run.id,
        run_attempt: run.run_attempt,
        job_id: j.id,
        job_name: j.name,
        runner_class: cls,
        runner_labels: j.labels,
        conclusion: j.conclusion,
        reused,
        created_at: j.created_at,
        started_at: j.started_at,
        completed_at: j.completed_at,
        queue_s: reused ? null : seconds(j.created_at, j.started_at),
        duration_s: duration,
        cost_usd_est: cost(cls, duration, costPerSelfHostedHour),
      }
    })
}

/** One record for the run attempt, summing its non-reused jobs. */
export function runRecord(run, jobs, { repo, pr, previousConclusion }) {
  const runner = jobs.reduce((s, j) => s + j.duration_s, 0)
  const selfHosted = jobs
    .filter((j) => j.runner_class.startsWith("gantry"))
    .reduce((s, j) => s + j.duration_s, 0)
  return {
    event: "ci.run",
    repo,
    workflow: run.name,
    run_id: run.id,
    run_attempt: run.run_attempt,
    trigger: run.event,
    head_branch: run.head_branch,
    branch_class: branchClass(run, pr),
    pr_number: pr,
    head_sha: run.head_sha,
    actor: run.actor?.login ?? null,
    conclusion: run.conclusion,
    previous_conclusion: previousConclusion,
    run_started_at: run.run_started_at,
    completed_at: run.updated_at,
    wall_s: seconds(run.run_started_at, run.updated_at),
    runner_s: runner,
    self_hosted_s: selfHosted,
    job_count: jobs.length,
    reused_job_count: jobs.filter((j) => j.reused).length,
    cost_usd_est: round4(jobs.reduce((s, j) => s + j.cost_usd_est, 0)),
  }
}

/** Copies the run's filter fields onto each job so job queries need no join. */
export const withRunFields = (jobs, run) =>
  jobs.map((j) => ({
    ...j,
    trigger: run.trigger,
    branch_class: run.branch_class,
    pr_number: run.pr_number,
  }))

const cost = (cls, secs, rate) => (cls.startsWith("gantry") ? round4((secs / 3600) * rate) : 0)
const round4 = (x) => Math.round(x * 1e4) / 1e4
