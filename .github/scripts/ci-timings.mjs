#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const seconds = (start, end) => (Date.parse(end) - Date.parse(start)) / 1000
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return (sorted[middle] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2
}

export function summarize(runs) {
  const groups = new Map()
  for (const run of runs) {
    for (const job of run.jobs) {
      if (job.status !== "completed" || job.conclusion === "skipped") continue
      const values = groups.get(job.name) ?? []
      values.push({
        queue: seconds(job.created_at, job.started_at),
        execution: seconds(job.started_at, job.completed_at),
        conclusion: job.conclusion,
      })
      groups.set(job.name, values)
    }
  }
  return [...groups]
    .map(([name, values]) => ({
      name,
      samples: values.length,
      failures: values.filter((v) => v.conclusion === "failure").length,
      cancellations: values.filter((v) => v.conclusion === "cancelled").length,
      medianQueueSeconds: median(values.map((v) => v.queue)),
      medianExecutionSeconds: median(values.map((v) => v.execution)),
      maxExecutionSeconds: Math.max(...values.map((v) => v.execution)),
    }))
    .sort((a, b) => b.medianExecutionSeconds - a.medianExecutionSeconds)
}

export function markdown(snapshot) {
  return [
    `CI timings: ${snapshot.repo}, ${snapshot.runs.length} completed runs.`,
    "",
    "Execution includes setup and uploads. Queue starts when GitHub creates the job, after dependency waits.",
    "Counts describe this sample, not a repository failure rate. Cancellations remain visible.",
    "",
    "| Job | Samples | Failures | Cancelled | Median queue (s) | Median execution (s) | Max execution (s) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...summarize(snapshot.runs).map(
      (v) =>
        `| ${v.name.replaceAll("|", "\\|")} | ${v.samples} | ${v.failures} | ${v.cancellations} | ${Math.round(v.medianQueueSeconds)} | ${Math.round(v.medianExecutionSeconds)} | ${Math.round(v.maxExecutionSeconds)} |`,
    ),
    "",
  ].join("\n")
}

function gh(args) {
  return JSON.parse(
    execFileSync("gh", args, {
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
    }),
  )
}

function jobsForAttempt(repo, id, attempt) {
  const jobs = []
  for (let page = 1; ; page++) {
    const result = gh([
      "api",
      `repos/${repo}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
    ])
    jobs.push(...result.jobs)
    if (result.jobs.length < 100) return jobs
  }
}

function collect(repo, workflow, limit) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Use an owner/repository name")
  const runs = gh([
    "run",
    "list",
    "--repo",
    repo,
    "--workflow",
    workflow,
    "--status",
    "completed",
    "--limit",
    String(limit),
    "--json",
    "databaseId,headSha,headBranch,event,conclusion,createdAt,updatedAt,url",
  ])
  return {
    version: 1,
    repo,
    workflow,
    collectedAt: new Date().toISOString(),
    runs: runs.map((run) => {
      const current = gh(["api", `repos/${repo}/actions/runs/${run.databaseId}`])
      if (current.status !== "completed")
        throw new Error(`Run ${run.databaseId} changed during collection. Collect again.`)
      return {
        ...run,
        attempt: current.run_attempt,
        jobs: jobsForAttempt(repo, run.databaseId, current.run_attempt).map(
          ({ id, name, status, conclusion, created_at, started_at, completed_at, steps }) => ({
            id,
            name,
            status,
            conclusion,
            created_at,
            started_at,
            completed_at,
            steps: steps.map(({ name, conclusion, started_at, completed_at }) => ({
              name,
              conclusion,
              started_at,
              completed_at,
            })),
          }),
        ),
      }
    }),
  }
}

function main(args) {
  const options = { repo: "aztec-labs-eng/obsidion-wallet", workflow: "CI", limit: "30" }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help") {
      console.log(
        "Usage: ci-timings.mjs [--repo owner/repo] [--workflow CI] [--limit 30] [--out snapshot.json] [--from snapshot.json]",
      )
      return
    }
    const key = args[i].slice(2)
    if (
      !args[i].startsWith("--") ||
      !["repo", "workflow", "limit", "out", "from"].includes(key) ||
      !args[i + 1]
    )
      throw new Error(`Invalid option: ${args[i]}`)
    options[key] = args[++i]
  }
  const limit = Number(options.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error("Limit must be between 1 and 100")
  const snapshot = options.from
    ? JSON.parse(readFileSync(options.from, "utf8"))
    : collect(options.repo, options.workflow, limit)
  if (snapshot.version !== 1) throw new Error("Unsupported timing snapshot version")
  if (options.out) writeFileSync(options.out, JSON.stringify(snapshot, null, 2) + "\n")
  console.log(markdown(snapshot))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
