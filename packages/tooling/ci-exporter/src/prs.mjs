#!/usr/bin/env node
// Exports merged PRs to the OTLP collector: one PR when it merges, or every PR merged in the last
// hours as a backfill. See docs/ci-metrics.md.
import { parseArgs } from "node:util"

import { DEFAULT_PROJECT, github, send } from "./main.mjs"
import { encodeLogs } from "./otlp.mjs"
import { prMergedRecord } from "./records.mjs"

const SERVICE = "pr-exporter"

async function pages(gh, path) {
  const all = []
  for (let page = 1; ; page++) {
    const items = await gh.get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`)
    all.push(...items)
    if (items.length < 100) return all
  }
}

async function record(gh, repo, number) {
  const [pr, files] = await Promise.all([
    gh.get(`pulls/${number}`),
    pages(gh, `pulls/${number}/files`),
  ])
  return pr.merged_at ? prMergedRecord(pr, files, { repo }) : null
}

/** The numbers of the PRs merged at or after `since`, read newest update first. */
async function mergedSince(gh, since) {
  const numbers = []
  for (let page = 1; ; page++) {
    const prs = await gh.get(
      `pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`,
    )
    numbers.push(...prs.filter((p) => Date.parse(p.merged_at) >= since).map((p) => p.number))
    if (prs.length < 100 || Date.parse(prs.at(-1).updated_at) < since) return numbers
  }
}

export async function collect({ repo, token, pr, since }) {
  const gh = github(repo, token)
  const numbers = pr != null ? [pr] : await mergedSince(gh, since)
  const records = []
  for (let i = 0; i < numbers.length; i += 8) {
    records.push(...(await Promise.all(numbers.slice(i, i + 8).map((n) => record(gh, repo, n)))))
  }
  // Loki takes a stream's lines oldest first.
  return records.filter(Boolean).sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at))
}

async function main() {
  const { values } = parseArgs({
    options: {
      "pr": { type: "string" },
      "backfill-hours": { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  })
  const env = process.env
  const repo = env.GITHUB_REPOSITORY
  const pr = values.pr ? Number(values.pr) : null
  const hours = values["backfill-hours"] ? Number(values["backfill-hours"]) : null
  if (!repo || !env.GITHUB_TOKEN) throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN must be set")
  if ((pr == null) === (hours == null) || !Number.isSafeInteger(pr ?? 1) || !((hours ?? 1) > 0)) {
    throw new Error("usage: prs.mjs (--pr <number> | --backfill-hours <n>) [--dry-run]")
  }
  const dryRun = values["dry-run"]
  if (!dryRun && !env.CI_OTEL_TOKEN) {
    console.log("::warning::CI_OTEL_TOKEN is not set; nothing was sent. See docs/ci-metrics.md.")
    return
  }
  const records = await collect({
    repo,
    token: env.GITHUB_TOKEN,
    pr,
    since: Date.now() - hours * 3_600_000,
  })
  console.log(`${records.length} merged PRs`)
  if (!records.length) return
  const payload = encodeLogs(records, {
    repo,
    project: env.CI_OTEL_PROJECT || DEFAULT_PROJECT,
    service: SERVICE,
    // A backfill writes to its own stream, because Loki refuses a line more than an hour older
    // than the newest line of the stream that the merges write to.
    environment: pr != null ? "ci" : "backfill",
  })
  if (dryRun) {
    console.log(JSON.stringify(payload, null, 2))
    return
  }
  await send(payload, env)
  console.log(`sent ${records.length} records`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
}
