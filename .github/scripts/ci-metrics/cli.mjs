#!/usr/bin/env node
// CI metrics CLI. `collect` writes a snapshot of workflow runs and jobs; `report` turns it into JSON and Markdown.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  SNAPSHOT_VERSION,
  countTestFiles,
  dropCopies,
  growth,
  markdown,
  normalizeJob,
  normalizeRun,
  parseTestLog,
  summarize,
} from "./metrics.mjs"

const USAGE = `Usage:
  cli.mjs collect [--repo owner/repo] [--workflow ci.yml] (--days N | --since ISO [--until ISO])
                  [--log-sample N] [--log-jobs REGEX] --out snapshot.json
  cli.mjs report --in snapshot.json [--json summary.json] [--md report.md] [--git-dir DIR] [--git-ref REF]`

const sleep = (t) => new Promise((r) => setTimeout(r, t))

export function githubApi(token, base = "https://api.github.com") {
  async function request(path, { text = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${base}/${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
        redirect: text ? "manual" : "follow",
      })
      // Log downloads redirect to a signed URL that rejects the API token.
      if (text && res.status === 302) {
        const blob = await fetch(res.headers.get("location"))
        if (blob.ok) return blob.text()
      } else if (res.ok) return text ? res.text() : res.json()
      if (res.status === 404 || res.status === 410 || attempt >= 5) {
        throw new Error(`GitHub ${res.status} for ${path}`)
      }
      const reset = Number(res.headers.get("x-ratelimit-reset"))
      const wait =
        res.headers.get("x-ratelimit-remaining") === "0" && reset
          ? reset * 1000 - Date.now() + 1000
          : Number(res.headers.get("retry-after")) * 1000 || 5000 * (attempt + 1)
      console.error(`GitHub ${res.status} for ${path}; retrying in ${Math.round(wait / 1000)}s`)
      await sleep(Math.max(1000, wait))
    }
  }
  return { get: (p) => request(p), text: (p) => request(p, { text: true }) }
}

async function pool(items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i], i)
      }
    }),
  )
  return out
}

/** Completed runs created in [from, to). Splits a window whose result count exceeds the API's 1,000 cap. */
async function listRuns(api, repo, workflow, from, to) {
  const range = `${new Date(from).toISOString().slice(0, 19)}Z..${new Date(to - 1000)
    .toISOString()
    .slice(0, 19)}Z`
  const path = (page) =>
    `repos/${repo}/actions/workflows/${workflow}/runs?status=completed&per_page=100&page=${page}&created=${range}`
  const first = await api.get(path(1))
  if (first.total_count > 1000) {
    if (to - from <= 60_000) throw new Error(`More than 1,000 runs in one minute at ${range}`)
    const mid = from + Math.floor((to - from) / 2 / 1000) * 1000
    return [
      ...(await listRuns(api, repo, workflow, from, mid)),
      ...(await listRuns(api, repo, workflow, mid, to)),
    ]
  }
  const runs = [...first.workflow_runs]
  for (let page = 2; runs.length < first.total_count; page++) {
    const { workflow_runs } = await api.get(path(page))
    if (!workflow_runs.length) break
    runs.push(...workflow_runs)
  }
  return runs
}

async function listJobs(api, repo, runId) {
  const jobs = []
  for (let page = 1; ; page++) {
    const res = await api.get(
      `repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100&page=${page}`,
    )
    jobs.push(...res.jobs)
    if (jobs.length >= res.total_count || !res.jobs.length) return jobs
  }
}

/** Evenly spaced sample of up to n items per key. */
function samplePerKey(items, key, n) {
  const groups = new Map()
  for (const x of items) groups.set(key(x), [...(groups.get(key(x)) ?? []), x])
  return [...groups.values()].flatMap((xs) =>
    xs.length <= n ? xs : Array.from({ length: n }, (_, i) => xs[Math.floor((i * xs.length) / n)]),
  )
}

export async function collect(
  api,
  { repo, workflow, since, until, logSample = 0, logJobs = "Web Wallet E2E" },
) {
  const from = Date.parse(since)
  const to = Date.parse(until)
  const raw = await listRuns(api, repo, workflow, from, to)
  const runs = [...new Map(raw.map((r) => [r.id, r])).values()]
    .map(normalizeRun)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  console.error(`${runs.length} runs`)
  await pool(runs, 8, async (run) => {
    run.jobs = dropCopies((await listJobs(api, repo, run.id)).map(normalizeJob))
  })
  if (logSample > 0) {
    const re = new RegExp(logJobs)
    const candidates = runs.flatMap((r) =>
      r.jobs.filter((j) => j.conclusion === "success" && re.test(j.name)),
    )
    const picked = samplePerKey(candidates, (j) => j.name, logSample)
    console.error(`${picked.length} job logs`)
    await pool(picked, 4, async (job) => {
      try {
        job.log = parseTestLog(await api.text(`repos/${repo}/actions/jobs/${job.id}/logs`))
      } catch (e) {
        console.error(`log ${job.id}: ${e.message}`)
      }
    })
  }
  return {
    version: SNAPSHOT_VERSION,
    repo,
    workflow,
    collectedAt: new Date().toISOString(),
    window: { start: new Date(from).toISOString(), end: new Date(to).toISOString() },
    runs,
  }
}

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim()
}

/** Test-file counts at the last commit of `ref` before each window edge. */
export function gitGrowth(dir, ref, window) {
  const at = (iso) => git(dir, "rev-list", "-1", "--first-parent", `--before=${iso}`, ref)
  const files = (sha) => (sha ? git(dir, "ls-tree", "-r", "--name-only", sha).split("\n") : [])
  const before = at(window.start)
  const after = at(window.end)
  return { ...growth(countTestFiles(files(before)), countTestFiles(files(after))), before, after }
}

function parseArgs(args) {
  const [command, ...rest] = args
  const opts = {}
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith("--") || rest[i + 1] === undefined)
      throw new Error(`Invalid option: ${rest[i]}\n${USAGE}`)
    opts[rest[i].slice(2)] = rest[i + 1]
  }
  return { command, opts }
}

function token() {
  return (
    process.env.GH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim()
  )
}

async function main(args) {
  const { command, opts } = parseArgs(args)
  if (command === "collect") {
    if (!opts.out) throw new Error(USAGE)
    const until = opts.until ?? new Date().toISOString()
    const since =
      opts.since ?? new Date(Date.parse(until) - Number(opts.days) * 86_400_000).toISOString()
    if (!Number.isFinite(Date.parse(since))) throw new Error(`Give --days or --since\n${USAGE}`)
    const repo = opts.repo ?? "aztec-labs-eng/obsidion-wallet"
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Use an owner/repository name")
    const snapshot = await collect(githubApi(token()), {
      repo,
      workflow: opts.workflow ?? "ci.yml",
      since,
      until,
      logSample: Number(opts["log-sample"] ?? 0),
      logJobs: opts["log-jobs"],
    })
    writeFileSync(opts.out, JSON.stringify(snapshot) + "\n")
  } else if (command === "report") {
    if (!opts.in) throw new Error(USAGE)
    const snapshot = JSON.parse(readFileSync(opts.in, "utf8"))
    if (snapshot.version !== SNAPSHOT_VERSION)
      throw new Error(`Unsupported snapshot version ${snapshot.version}`)
    const growthRows = opts["git-dir"]
      ? gitGrowth(opts["git-dir"], opts["git-ref"] ?? "HEAD", snapshot.window)
      : null
    const summary = summarize(snapshot, { growth: growthRows })
    if (opts.json) writeFileSync(opts.json, JSON.stringify(summary, null, 2) + "\n")
    const md = markdown(summary)
    if (opts.md) writeFileSync(opts.md, md)
    else console.log(md)
  } else throw new Error(USAGE)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}
