#!/usr/bin/env node
/**
 * Fails the gate when a job the plan booked never reported.
 *
 * `ci-gate-check.sh` scores `skipped` as a pass, because a change outside a suite's domain
 * legitimately never runs it. That is blind to the opposite case — the plan says a suite is in
 * domain and the suite does not start. Only the plan can tell those apart, so this reads it.
 *
 *   RECORD=<json> REPORTED=<"job result" lines> ci-reconcile.mjs
 */

import { readFileSync } from "node:fs"

import { JOBS } from "./ci-graph.mjs"

const record = JSON.parse(process.env.RECORD || "{}")
const reported = Object.fromEntries(
  (process.env.REPORTED || "")
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter(([name, result]) => name && result),
)

/** Which ci.yml job calls which sub-workflow — read off ci.yml rather than restated here. */
const callers = {}
let current = null
for (const line of readFileSync(".github/workflows/ci.yml", "utf8").split("\n")) {
  const job = line.match(/^ {2}([a-z0-9-]+):\s*$/)
  if (job) current = job[1]
  const uses = line.match(/^\s+uses:\s+\.\/(\.github\/workflows\/\S+)/)
  if (uses && current) callers[uses[1]] = current
}

const missing = []
for (const [job, verdict] of Object.entries(record)) {
  if (!verdict.run) continue
  const caller = JOBS[job]?.reportsAs ?? callers[JOBS[job]?.workflow]
  if (!caller) {
    missing.push(`${job}: no ci.yml job reports it`)
    continue
  }
  const result = reported[caller]
  if (result !== "success" && result !== "failure")
    missing.push(
      `${job}: booked by ${verdict.path}, but ${caller} reported "${result ?? "nothing"}"`,
    )
}

if (missing.length) {
  for (const m of missing) console.log(`::error::${m}`)
  console.log(`\n${missing.length} booked job(s) never ran. A skip here is not a pass.`)
  process.exit(1)
}

const booked = Object.values(record).filter((v) => v.run).length
console.log(`Plan booked ${booked} job(s); all reported.`)
