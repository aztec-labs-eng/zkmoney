#!/usr/bin/env node
/**
 * Guards shards.json against the spec files on disk: every spec must be claimed by exactly one
 * shard. Without this, adding a spec and forgetting the matrix means it silently never runs on CI —
 * a green tick for a test nobody executed.
 *
 * Prints the matrix JSON on stdout so the workflow can feed it to `fromJSON`.
 */
import { readdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "..")
const { shards } = JSON.parse(readFileSync(resolve(here, "shards.json"), "utf8"))

/** Every spec under e2e/, as the slash-joined path Playwright's filters match against. */
function specsUnder(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) return specsUnder(resolve(dir, entry.name), path)
    return entry.name.endsWith(".spec.ts") ? [path] : []
  })
}

/**
 * Specs the sharded config never runs: `preflight/` is a project dependency that Playwright runs
 * ahead of every shard's own specs, so a shard must not claim it as work of its own, and
 * `handoff-bridge/` belongs to playwright.bridge.config.ts, which needs two origins and no sandbox.
 */
const NOT_SHARDED = [/^preflight\//, /^handoff-bridge\//]

const specs = specsUnder(root).filter((s) => !NOT_SHARDED.some((re) => re.test(s)))

// A shard's `specs` are Playwright path filters — substrings matched against the spec path. A
// shard with none runs only its `sdk` suite.
const claims = new Map(specs.map((s) => [s, []]))
for (const shard of shards) {
  if (!shard.specs && !shard.sdk) throw new Error(`shard "${shard.name}": nothing to run`)
  for (const filter of shard.specs.split(/\s+/).filter(Boolean)) {
    const hit = specs.filter((s) => s.includes(filter))
    if (hit.length === 0)
      throw new Error(`shard "${shard.name}": filter "${filter}" matches no spec`)
    for (const s of hit) claims.get(s).push(shard.name)
  }
}

const unclaimed = [...claims].filter(([, owners]) => owners.length === 0).map(([s]) => s)
const doubled = [...claims].filter(([, owners]) => owners.length > 1)

const problems = []
if (unclaimed.length) {
  problems.push(`not in any shard (they would never run): ${unclaimed.join(", ")}`)
}
for (const [spec, owners] of doubled) {
  problems.push(`${spec} is claimed by ${owners.length} shards: ${owners.join(", ")}`)
}
if (problems.length) {
  console.error(`e2e/support/shards.json is out of sync with e2e/:\n  - ${problems.join("\n  - ")}`)
  process.exit(1)
}

console.log(JSON.stringify(shards))
