// Pure CI metrics: snapshot normalization, weekly summary, Markdown, test-file growth and log parsing.
// See docs/ci-metrics.md for the metric definitions and the benchmark rules.

export const SNAPSHOT_VERSION = 1
export const SUMMARY_VERSION = 1

const FAILED = new Set(["failure", "timed_out", "startup_failure"])
const PROTECTED = new Set(["main", "alpha", "next", "v6"])
// A full run executes both sandbox suites that every full plan selects.
const FULL_RUN_JOBS = ["Sandbox Tests / SDK Integration Tests", "Sandbox Tests / Web Wallet E2E"]
const GATE = "gate"

const ms = (s) => (s ? Date.parse(s) : NaN)
const minutes = (a, b) => (ms(b) - ms(a)) / 60_000
const round = (x, d = 1) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null)

/** Nearest-rank percentile; null for an empty sample. */
export function percentile(values, p) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!xs.length) return null
  return xs[Math.max(0, Math.ceil(p * xs.length) - 1)]
}

export function runnerClass(labels = []) {
  const l = labels.join(" ")
  if (l.includes("ondemand")) return "on-demand"
  if (l.includes("gantry")) return "spot"
  if (/ubuntu|macos|windows/.test(l)) return "github-hosted"
  return "unknown"
}

export function normalizeRun(run) {
  return {
    id: run.id,
    attempt: run.run_attempt,
    event: run.event,
    branch: run.head_branch,
    sha: run.head_sha,
    pr: run.pull_requests?.[0]?.number ?? null,
    conclusion: run.conclusion,
    createdAt: run.created_at,
    startedAt: run.run_started_at,
    updatedAt: run.updated_at,
    jobs: [],
  }
}

export function normalizeJob(job) {
  return {
    id: job.id,
    name: job.name,
    attempt: job.run_attempt,
    conclusion: job.conclusion,
    runner: runnerClass(job.labels),
    createdAt: job.created_at,
    startedAt: job.started_at,
    completedAt: job.completed_at,
  }
}

/** Drops the jobs a re-run attempt copies from an earlier attempt; they keep the original timestamps. */
export function dropCopies(jobs) {
  const seen = new Set()
  return [...jobs]
    .sort((a, b) => a.attempt - b.attempt)
    .filter((j) => {
      if (!j.startedAt) return true
      const k = `${j.name}\u0000${j.startedAt}\u0000${j.completedAt}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
}

const ANSI = /\x1b\[[0-9;]*m/g
const PW_LINE = /^\s*([✓✘×-])\s+\d+ \[[^\]]*\] › e2e\/(\S+\.spec\.ts):\d+:\d+ › /
const HARNESS_LINE = /\b(PASS|FAIL|TOLERATED) [a-z0-9-]+ \(\d+s\)/

/**
 * Classifies one E2E job log. Preflight specs are harness checks, not selected suites.
 * allDisabled is null when the log has no test lines.
 */
export function parseTestLog(text) {
  let ran = 0
  let skipped = 0
  let harness = 0
  for (const raw of text.split("\n")) {
    const line = raw.replace(ANSI, "").replace(/^\S+Z /, "")
    if (HARNESS_LINE.test(line)) harness++
    const m = PW_LINE.exec(line)
    if (!m || m[2].startsWith("preflight/")) continue
    if (m[1] === "-") skipped++
    else ran++
  }
  const allDisabled = ran + skipped + harness === 0 ? null : ran === 0 && harness === 0
  return { ran, skipped, harness, allDisabled }
}

/** Test files per package directory. A package directory is one with a tracked package.json. */
export function countTestFiles(paths) {
  const pkgs = paths
    .filter((p) => p.endsWith("/package.json"))
    .map((p) => p.slice(0, -"/package.json".length))
    .sort((a, b) => b.length - a.length)
  const counts = {}
  for (const p of paths) {
    if (!/\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || p.includes("node_modules/")) continue
    const pkg = pkgs.find((d) => p.startsWith(`${d}/`)) ?? "(root)"
    counts[pkg] = (counts[pkg] ?? 0) + 1
  }
  return counts
}

export function growth(before, after) {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
  const rows = names.map((pkg) => ({
    pkg,
    before: before[pkg] ?? 0,
    after: after[pkg] ?? 0,
    change: (after[pkg] ?? 0) - (before[pkg] ?? 0),
  }))
  const total = (k) => rows.reduce((s, r) => s + r[k], 0)
  return {
    total: { before: total("before"), after: total("after"), change: total("change") },
    packages: rows,
  }
}

const ran = (j) =>
  j.conclusion !== "skipped" && j.startedAt && j.completedAt && ms(j.completedAt) >= ms(j.startedAt)
const jobMinutes = (j) => (ran(j) ? minutes(j.startedAt, j.completedAt) : 0)
const isPrRun = (r) =>
  r.event === "pull_request" || (r.event === "workflow_dispatch" && !PROTECTED.has(r.branch))

/** One record per run attempt. Earlier attempts take their outcome from their jobs. */
export function attempts(run) {
  const by = new Map()
  for (const j of run.jobs) by.set(j.attempt, [...(by.get(j.attempt) ?? []), j])
  return [...by]
    .sort(([a], [b]) => a - b)
    .map(([n, jobs]) => {
      let conclusion = run.conclusion
      if (n !== run.attempt) {
        conclusion = jobs.some((j) => FAILED.has(j.conclusion))
          ? "failure"
          : jobs.some((j) => j.conclusion === "cancelled")
          ? "cancelled"
          : "success"
      }
      const executed = jobs.filter(ran)
      const start = n === 1 ? run.createdAt : jobs.map((j) => j.createdAt).sort()[0]
      const end = executed
        .map((j) => j.completedAt)
        .sort()
        .at(-1)
      const full = FULL_RUN_JOBS.every((p) => executed.some((j) => j.name.startsWith(p)))
      const kind = executed.every((j) => j.name === GATE || j.name.startsWith("Plan "))
        ? "skipped"
        : full
        ? "full"
        : "partial"
      return {
        run,
        n,
        jobs,
        executed,
        conclusion: FAILED.has(conclusion) ? "failure" : conclusion,
        start,
        end,
        kind,
      }
    })
}

function addTo(map, key, value) {
  map.set(key, (map.get(key) ?? 0) + value)
}

function stats(values) {
  return {
    n: values.filter(Number.isFinite).length,
    p50: round(percentile(values, 0.5)),
    p90: round(percentile(values, 0.9)),
  }
}

/** `next` red spans: a failed push run opens a span; the next successful push run closes it. Cancelled runs are ignored. */
export function redSpans(runs, windowStart, windowEnd, branch = "next") {
  const pushes = runs
    .filter(
      (r) =>
        r.event === "push" &&
        r.branch === branch &&
        (r.conclusion === "success" || FAILED.has(r.conclusion)),
    )
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt))
  const spans = []
  let open = null
  for (const r of pushes) {
    if (FAILED.has(r.conclusion) && !open) open = { from: r.updatedAt, firstRun: r.id }
    if (r.conclusion === "success" && open) {
      spans.push({ ...open, to: r.updatedAt, fixRun: r.id })
      open = null
    }
  }
  if (open) spans.push({ ...open, to: null, fixRun: null })
  const lo = ms(windowStart)
  const hi = ms(windowEnd)
  const clipped = spans
    .map((s) => ({
      ...s,
      hours: round((Math.min(hi, s.to ? ms(s.to) : hi) - Math.max(lo, ms(s.from))) / 3_600_000, 2),
    }))
    .filter((s) => s.hours > 0)
  const hours = clipped.reduce((s, x) => s + x.hours, 0)
  return {
    spans: clipped,
    redHours: round(hours, 1),
    redShare: round(hours / ((hi - lo) / 3_600_000), 3),
  }
}

export function summarize(snapshot, { growth: growthRows = null, top = 15 } = {}) {
  const { window } = snapshot
  const runs = snapshot.runs.map((r) => ({ ...r, jobs: dropCopies(r.jobs) }))
  const all = runs.flatMap(attempts)
  const pr = all.filter((a) => isPrRun(a.run) && a.kind !== "skipped")

  // Latency
  const wall = (kind) =>
    pr
      .filter((a) => a.n === 1 && a.kind === kind && a.conclusion === "success")
      .map((a) => minutes(a.start, a.end))
  const failedPr = pr.filter((a) => a.conclusion === "failure")
  const firstFailure = failedPr
    .map(
      (a) =>
        a.executed
          .filter((j) => FAILED.has(j.conclusion) && j.name !== GATE)
          .map((j) => j.completedAt)
          .sort()[0],
    )
    .map((t, i) => (t ? minutes(failedPr[i].start, t) : NaN))
  const gateVerdict = failedPr.map((a) => {
    const g = a.executed.find((j) => j.name === GATE)
    return g ? minutes(a.start, g.completedAt) : NaN
  })
  const lastJob = new Map()
  const okFull = pr.filter((a) => a.n === 1 && a.kind === "full" && a.conclusion === "success")
  for (const a of okFull) {
    const last = a.executed
      .filter((j) => j.name !== GATE)
      .sort((x, y) => ms(y.completedAt) - ms(x.completedAt))[0]
    if (last) addTo(lastJob, last.name, 1)
  }
  const criticalPath = [...lastJob]
    .map(([job, n]) => ({ job, share: round(n / okFull.length, 3) }))
    .sort((a, b) => b.share - a.share)

  // Cost
  const byJob = new Map()
  const byClass = new Map()
  const byOutcome = new Map()
  const byEvent = new Map()
  let rerunMin = 0
  for (const a of all) {
    for (const j of a.executed) {
      const m = jobMinutes(j)
      const k = `${j.name}\u0000${j.runner}`
      byJob.set(k, [...(byJob.get(k) ?? []), { m, ok: j.conclusion === "success" }])
      addTo(byClass, j.runner, m)
      addTo(byOutcome, a.conclusion, m)
      addTo(byEvent, isPrRun(a.run) ? "pr" : a.run.event, m)
      if (a.n > 1) rerunMin += m
    }
  }
  const totalMin = [...byClass.values()].reduce((s, x) => s + x, 0)
  const hours = (m) => round(m / 60)
  const jobHours = [...byJob]
    .map(([k, xs]) => {
      const [job, runner] = k.split("\u0000")
      const ok = xs.filter((x) => x.ok).map((x) => x.m)
      return {
        job,
        runner,
        runs: xs.length,
        hours: hours(xs.reduce((sum, x) => sum + x.m, 0)),
        successP50Min: round(percentile(ok, 0.5)),
      }
    })
    .sort((a, b) => b.hours - a.hours)

  const disabled = new Map()
  for (const a of all)
    for (const j of a.executed) {
      if (j.log?.allDisabled == null) continue
      const d = disabled.get(j.name) ?? { sampled: 0, allDisabled: 0 }
      d.sampled++
      if (j.log.allDisabled) d.allDisabled++
      disabled.set(j.name, d)
    }
  const successMin = new Map()
  for (const a of all)
    for (const j of a.executed)
      if (j.conclusion === "success") addTo(successMin, j.name, jobMinutes(j))
  const disabledJobs = [...disabled]
    .map(([job, d]) => ({
      job,
      ...d,
      estimatedHours: hours(((successMin.get(job) ?? 0) * d.allDisabled) / d.sampled),
    }))
    .sort((a, b) => b.estimatedHours - a.estimatedHours)

  // Reliability
  const firstAttempt = new Map()
  for (const a of all.filter((x) => x.n === 1))
    for (const j of a.executed) {
      if (j.name === GATE || !(j.conclusion === "success" || FAILED.has(j.conclusion))) continue
      const s = firstAttempt.get(j.name) ?? { runs: 0, failed: 0 }
      s.runs++
      if (FAILED.has(j.conclusion)) s.failed++
      firstAttempt.set(j.name, s)
    }
  const bySha = new Map()
  for (const r of runs)
    for (const j of r.jobs) {
      if (!ran(j) || j.name === GATE) continue
      const k = `${r.sha}\u0000${j.name}`
      bySha.set(k, [...(bySha.get(k) ?? []), j])
    }
  const flakes = new Map()
  for (const [k, js] of bySha) {
    const name = k.split("\u0000")[1]
    const ordered = js.sort((a, b) => ms(a.startedAt) - ms(b.startedAt))
    const i = ordered.findIndex((j) => FAILED.has(j.conclusion))
    if (i < 0) continue
    const f = flakes.get(name) ?? { failedShas: 0, flakyShas: 0 }
    f.failedShas++
    if (ordered.slice(i + 1).some((j) => j.conclusion === "success")) f.flakyShas++
    flakes.set(name, f)
  }

  // Queue
  const waits = new Map()
  for (const r of runs)
    for (const j of r.jobs)
      if (ran(j))
        waits.set(j.runner, [...(waits.get(j.runner) ?? []), minutes(j.createdAt, j.startedAt)])

  const prRuns = runs.filter(
    (r) =>
      isPrRun(r) && r.jobs.some((j) => ran(j) && j.name !== GATE && !j.name.startsWith("Plan ")),
  )
  const prCount = new Set(prRuns.map((r) => r.pr ?? r.branch)).size
  const prHours = (byEvent.get("pr") ?? 0) / 60

  return {
    version: SUMMARY_VERSION,
    repo: snapshot.repo,
    workflow: snapshot.workflow,
    window,
    volume: {
      runs: runs.length,
      attempts: all.length,
      prRuns: prRuns.length,
      prs: prCount,
      pushRunsNext: runs.filter((r) => r.event === "push" && r.branch === "next").length,
    },
    latency: {
      fullSuccessWallMin: stats(wall("full")),
      partialSuccessWallMin: stats(wall("partial")),
      firstFailureMin: stats(firstFailure),
      failedGateVerdictMin: stats(gateVerdict),
      criticalPath: criticalPath.slice(0, top),
    },
    cost: {
      runnerHours: hours(totalMin),
      runnerHoursPerDay: round(totalMin / 60 / ((ms(window.end) - ms(window.start)) / 86_400_000)),
      byRunnerClass: Object.fromEntries([...byClass].map(([k, m]) => [k, hours(m)])),
      byEvent: Object.fromEntries([...byEvent].map(([k, m]) => [k, hours(m)])),
      byAttemptOutcome: Object.fromEntries([...byOutcome].map(([k, m]) => [k, hours(m)])),
      perPrRunHours: round(prRuns.length ? prHours / prRuns.length : null, 2),
      perPrHours: round(prCount ? prHours / prCount : null, 2),
      byJob: jobHours.slice(0, top * 2),
      waste: {
        cancelledHours: hours(byOutcome.get("cancelled") ?? 0),
        failedHours: hours(byOutcome.get("failure") ?? 0),
        rerunAttemptHours: hours(rerunMin),
        allDisabledJobs: disabledJobs,
      },
    },
    reliability: {
      next: redSpans(runs, window.start, window.end),
      firstAttemptFailure: [...firstAttempt]
        .map(([job, s]) => ({ job, ...s, rate: round(s.failed / s.runs, 3) }))
        .sort((a, b) => b.failed - a.failed)
        .slice(0, top),
      flakes: [...flakes]
        .map(([job, f]) => ({ job, ...f }))
        .filter((f) => f.flakyShas > 0)
        .sort((a, b) => b.flakyShas - a.flakyShas)
        .slice(0, top),
    },
    queue: Object.fromEntries([...waits].map(([k, v]) => [k, stats(v)])),
    growth: growthRows,
  }
}

const cell = (v) => (v == null ? "–" : String(v).replaceAll("|", "\\|"))
const table = (head, rows) =>
  [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
  ].join("\n")

export function markdown(s) {
  const { latency: l, cost: c, reliability: r } = s
  const pct = (x) => (x == null ? "–" : `${round(x * 100)}%`)
  const out = [
    `# CI metrics: ${s.window.start.slice(0, 10)} to ${s.window.end.slice(0, 10)}`,
    "",
    `Workflow \`${s.workflow}\` in \`${s.repo}\`: ${s.volume.runs} runs, ${s.volume.attempts} attempts, ${s.volume.prRuns} PR runs over ${s.volume.prs} PRs, ${s.volume.pushRunsNext} push runs on \`next\`. Definitions: \`docs/ci-metrics.md\`.`,
    "",
    "## Latency",
    "",
    table(
      ["Metric", "n", "p50 (min)", "p90 (min)"],
      [
        ["Full PR run wall time, successful first attempt", ...Object.values(l.fullSuccessWallMin)],
        [
          "Partial PR run wall time, successful first attempt",
          ...Object.values(l.partialSuccessWallMin),
        ],
        ["Time to first failed job, failed PR attempt", ...Object.values(l.firstFailureMin)],
        ["Time to gate verdict, failed PR attempt", ...Object.values(l.failedGateVerdictMin)],
      ],
    ),
    "",
    "Critical path: the last job to finish in a successful full PR run.",
    "",
    table(
      ["Job", "Share"],
      l.criticalPath.slice(0, 5).map((x) => [x.job, pct(x.share)]),
    ),
    "",
    "## Cost",
    "",
    `${c.runnerHours} runner hours, ${c.runnerHoursPerDay} a day. ${c.perPrRunHours} hours per PR run and ${c.perPrHours} hours per PR.`,
    "",
    table(["Runner class", "Hours"], Object.entries(c.byRunnerClass)),
    "",
    table(["Attempt outcome", "Hours"], Object.entries(c.byAttemptOutcome)),
    "",
    table(
      ["Job", "Runner", "Runs", "Hours", "Success p50 (min)"],
      c.byJob.slice(0, 15).map((j) => [j.job, j.runner, j.runs, j.hours, j.successP50Min]),
    ),
    "",
    `Waste: ${c.waste.cancelledHours} h in cancelled attempts, ${c.waste.failedHours} h in failed attempts, ${c.waste.rerunAttemptHours} h in re-run attempts.`,
    "",
  ]
  if (c.waste.allDisabledJobs.length)
    out.push(
      "Jobs whose selected suites were all disabled, from sampled logs:",
      "",
      table(
        ["Job", "Sampled", "All disabled", "Estimated hours"],
        c.waste.allDisabledJobs.map((d) => [d.job, d.sampled, d.allDisabled, d.estimatedHours]),
      ),
      "",
    )
  out.push(
    "## Reliability",
    "",
    `\`next\` was red ${r.next.redHours} h (${pct(r.next.redShare)} of the window) over ${
      r.next.spans.length
    } spans.`,
    "",
    table(
      ["Job", "First attempts", "Failed", "Rate"],
      r.firstAttemptFailure.slice(0, 10).map((x) => [x.job, x.runs, x.failed, pct(x.rate)]),
    ),
    "",
    "Flakes: a job failed and later passed on the same SHA.",
    "",
    table(
      ["Job", "SHAs with a failure", "Flaky SHAs"],
      r.flakes.slice(0, 10).map((x) => [x.job, x.failedShas, x.flakyShas]),
    ),
    "",
    "## Queue",
    "",
    table(
      ["Runner class", "Jobs", "p50 wait (min)", "p90 wait (min)"],
      Object.entries(s.queue).map(([k, v]) => [k, v.n, v.p50, v.p90]),
    ),
    "",
  )
  if (s.growth)
    out.push(
      "## Test file growth",
      "",
      `${s.growth.total.after} test files, ${s.growth.total.change >= 0 ? "+" : ""}${
        s.growth.total.change
      } in the window.`,
      "",
      table(
        ["Package", "Before", "After", "Change"],
        s.growth.packages
          .filter((p) => p.after || p.before)
          .map((p) => [p.pkg, p.before, p.after, p.change]),
      ),
      "",
    )
  return out.join("\n")
}
