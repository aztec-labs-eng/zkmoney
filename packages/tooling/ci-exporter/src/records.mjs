// Shapes GitHub Actions run and job data into the exporter's records. Pure: no network, no clock.

const LONG_LIVED = new Set(["next", "v6", "main", "alpha"])

export function runnerClass(labels) {
  const all = (labels ?? []).join(" ")
  if (all.includes("ondemand")) return "gantry-ondemand"
  if (all.includes("gantry")) return "gantry"
  if (/\b(ubuntu|macos|windows)-/.test(all)) return "github-hosted"
  return "other"
}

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
  run.event !== "push" &&
  !run.pull_requests?.length &&
  (run.event === "pull_request" || !LONG_LIVED.has(run.head_branch ?? ""))

/**
 * Whether GitHub reported that the job's runner stopped mid-job, as a Spot reclaim or a Gantry
 * termination does.
 */
export const runnerLost = (annotations) =>
  (annotations ?? []).some(
    (a) => a.annotation_level === "failure" && /lost communication with the server/.test(a.message),
  )

/** Whether a job's annotations can show a runner loss. */
export const mayHaveLostRunner = (j) =>
  j.runner_id != null && (j.conclusion === "failure" || j.conclusion === "cancelled")

/**
 * One record per job of the attempt that got a runner. Skipped jobs and jobs cancelled while queued
 * have none. A job that "re-run failed jobs" carried over from an earlier attempt keeps that
 * attempt's timestamps, so it is marked `reused` and counts no time.
 */
export function jobRecords(run, jobs, { repo, pr, prDraft = null, annotations = new Map() }) {
  const attemptStart = Date.parse(run.run_started_at)
  return jobs
    .filter((j) => j.runner_id != null && j.started_at)
    .map((j) => {
      const reused = Date.parse(j.started_at) < attemptStart
      return {
        event: "ci.job",
        repo,
        workflow: run.name,
        run_id: run.id,
        run_attempt: run.run_attempt,
        job_id: j.id,
        job_name: j.name,
        runner_class: runnerClass(j.labels),
        runner_labels: j.labels,
        conclusion: j.conclusion,
        runner_lost: !reused && runnerLost(annotations.get(j.id)),
        reused,
        created_at: j.created_at,
        started_at: j.started_at,
        completed_at: j.completed_at,
        queue_s: reused ? null : seconds(j.created_at, j.started_at),
        duration_s: reused ? 0 : seconds(j.started_at, j.completed_at) ?? 0,
        trigger: run.event,
        branch_class: branchClass(run, pr),
        pr_number: pr,
        pr_draft: prDraft,
      }
    })
}

const SPOT_EVICTED = "Server.SpotInstanceTermination"

/**
 * One record per CI3 build instance, from the "ci3 instance" notices that
 * .github/ci3_instances.sh writes from EC2's description. An instance with no termination time yet
 * counts until the run completed. CI3 relaunches only after a spot reclaim, and terminates the
 * reclaimed instance itself first, so a spot instance followed by another one was evicted.
 */
export function instanceRecords(run, jobs, { repo, pr, prDraft = null, annotations = new Map() }) {
  return jobs.flatMap((j) =>
    (annotations.get(j.id) ?? [])
      .filter((a) => a.annotation_level === "notice" && a.title === "ci3 instance")
      .map((a) => JSON.parse(a.message))
      .sort((a, b) => Date.parse(a.launched_at) - Date.parse(b.launched_at))
      .map((i, n, all) => {
        const ended = /\((\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) GMT\)/.exec(i.transition ?? "")
        const endedAt = ended ? `${ended[1]}T${ended[2]}Z` : null
        return {
          event: "ci.instance",
          repo,
          workflow: run.name,
          run_id: run.id,
          run_attempt: run.run_attempt,
          job_id: j.id,
          instance_id: i.id,
          instance_type: i.type,
          lifecycle: i.lifecycle,
          state: i.state,
          evicted:
            i.state_reason === SPOT_EVICTED || (i.lifecycle === "spot" && n < all.length - 1),
          launched_at: i.launched_at,
          ended_at: endedAt,
          queue_s: seconds(j.started_at, i.launched_at),
          instance_s: seconds(i.launched_at, endedAt ?? run.updated_at) ?? 0,
          trigger: run.event,
          branch_class: branchClass(run, pr),
          pr_number: pr,
          pr_draft: prDraft,
        }
      }),
  )
}

/**
 * One record for the run attempt, summing its non-reused jobs. Self-hosted time is Gantry jobs'
 * and CI3 build instances'.
 */
export function runRecord(
  run,
  jobs,
  { repo, pr, prDraft = null, previousConclusion, instances = [] },
) {
  const runner = jobs.reduce((s, j) => s + j.duration_s, 0)
  const instanceS = instances.reduce((s, i) => s + i.instance_s, 0)
  const selfHosted =
    jobs.filter((j) => j.runner_class.startsWith("gantry")).reduce((s, j) => s + j.duration_s, 0) +
    instanceS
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
    pr_draft: prDraft,
    head_sha: run.head_sha,
    actor: run.actor?.login ?? null,
    conclusion: run.conclusion,
    previous_conclusion: previousConclusion,
    run_started_at: run.run_started_at,
    completed_at: run.updated_at,
    wall_s: seconds(run.run_started_at, run.updated_at),
    runner_s: runner,
    self_hosted_s: selfHosted,
    instance_s: instanceS,
    instance_count: instances.length,
    spot_evictions: instances.filter((i) => i.evicted).length,
  }
}
