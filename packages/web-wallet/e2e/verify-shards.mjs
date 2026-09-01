#!/usr/bin/env node
/**
 * Guards e2e/shards.json against the spec files on disk: every spec must be claimed by exactly one
 * shard. Without this, adding a spec and forgetting the matrix means it silently never runs on CI —
 * a green tick for a test nobody executed.
 *
 * Prints the matrix JSON on stdout so the workflow can feed it to `fromJSON`.
 */
import { readdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const { shards } = JSON.parse(readFileSync(resolve(here, "shards.json"), "utf8"))
const specs = readdirSync(here).filter((f) => f.endsWith(".spec.ts"))

// A shard's `specs` are Playwright path filters — substrings matched against the spec path.
const claims = new Map(specs.map((s) => [s, []]))
for (const shard of shards) {
  for (const filter of shard.specs.split(/\s+/)) {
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
  console.error(`e2e/shards.json is out of sync with e2e/:\n  - ${problems.join("\n  - ")}`)
  process.exit(1)
}

console.log(JSON.stringify(shards))
