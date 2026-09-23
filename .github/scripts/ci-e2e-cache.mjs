#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { ciMatrix } from "../../packages/e2e-harness/src/ci-matrix.mjs"
import { suites } from "../../packages/e2e-harness/src/suites.mjs"
import { gitIndexEntries, testCacheKey } from "../../scripts/ci-test-cache.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const markerRoot = ".context/e2e-test-cache"
const excludedInputs = new Set([
  // The shared stack uses docker compose to pull Postgres and Redis. It never builds this image;
  // backend deployment owns Dockerfile.service. A Dockerfile-only PR such as #1905 can reuse E2E.
  "packages/backend/Dockerfile.service",
])

export function workspaceProjectsFromIndex(entries, root = repoRoot) {
  const manifestPaths = new Set(
    entries.map(({ path }) => path).filter((path) => path.endsWith("/package.json")),
  )
  const workspace = readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8")
  const declarations = [...workspace.matchAll(/^[ \t]*-[ \t]+(packages\/[^\s#]+)[ \t]*$/gm)].map(
    (match) => match[1],
  )
  const paths = new Set()
  for (const declaration of declarations) {
    if (declaration.endsWith("/*")) {
      const prefix = declaration.slice(0, -1)
      for (const path of manifestPaths) {
        if (!path.startsWith(prefix)) continue
        const remainder = path.slice(prefix.length)
        if (/^[^/]+\/package\.json$/.test(remainder))
          paths.add(path.slice(0, -"/package.json".length))
      }
    } else paths.add(declaration)
  }
  return [...paths].sort().map((path) => {
    const manifestPath = `${path}/package.json`
    if (!manifestPaths.has(manifestPath) || !existsSync(resolve(root, manifestPath))) {
      throw new Error(`workspace package manifest is missing: ${manifestPath}`)
    }
    const manifest = JSON.parse(readFileSync(resolve(root, manifestPath), "utf8"))
    if (!manifest.name) throw new Error(`workspace package has no name: ${manifestPath}`)
    return { name: manifest.name, path, manifest }
  })
}

export function e2eShardKey(shard, projects, entries) {
  const allSpecs = new Set(suites.map(({ path }) => `packages/web-wallet/e2e/${path}`))
  const selectedSpecs = new Set(
    suites
      .filter((suite) =>
        shard.name === "canary" ? suite.canary : suite.phase === (shard.mode || "isolated"),
      )
      .map(({ path }) => `packages/web-wallet/e2e/${path}`),
  )
  return testCacheKey(
    {
      package: "@obsidion/ci-sandbox-e2e",
      path: "packages/ci/sandbox-e2e",
      command: `shared-e2e:${shard.name}:${shard.mode}:${shard.specs}`,
    },
    projects,
    entries,
    { platform: "linux", arch: "x64", nodeVersion: "22" },
    {
      prefix: "sandbox-e2e-v1",
      includeEntry: ({ path }) =>
        !excludedInputs.has(path) && (!allSpecs.has(path) || selectedSpecs.has(path)),
    },
  )
}

export function shardMarkerPath(name) {
  if (!["ordinary", "expiry", "canary", "migration"].includes(name)) {
    throw new Error(`unknown E2E shard: ${name}`)
  }
  return `${markerRoot}/${name}.json`
}

export function uncachedShards(shards, root = repoRoot) {
  return shards.filter((shard) => {
    try {
      const marker = JSON.parse(readFileSync(resolve(root, shardMarkerPath(shard.name)), "utf8"))
      return marker.name !== shard.name || marker.key !== shard.key
    } catch {
      return true
    }
  })
}

function keyedShards() {
  const entries = gitIndexEntries(repoRoot)
  const projects = workspaceProjectsFromIndex(entries)
  const shards = [...ciMatrix("shared"), ...ciMatrix("canary")]
  return new Map(
    shards.map((shard) => [shard.name, { ...shard, key: e2eShardKey(shard, projects, entries) }]),
  )
}

function main(argv) {
  const [command, value, suppliedKey] = argv
  const shards = keyedShards()
  if (command === "keys") {
    for (const [name, shard] of shards) console.log(`${name}=${shard.key}`)
  } else if (command === "matrix") {
    if (!["shared", "canary"].includes(value)) throw new Error(`unknown E2E mode: ${value}`)
    const selected = ciMatrix(value).map(({ name }) => shards.get(name))
    const misses = uncachedShards(selected)
    console.log(`matrix=${JSON.stringify(misses)}`)
    console.log(`run_e2e=${misses.length > 0}`)
  } else if (command === "mark") {
    const shard = shards.get(value)
    if (!shard || suppliedKey !== shard.key) throw new Error(`E2E cache key mismatch: ${value}`)
    const path = resolve(repoRoot, shardMarkerPath(value))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ name: value, key: shard.key }))
  } else
    throw new Error("Usage: ci-e2e-cache.mjs keys | matrix <shared|canary> | mark <name> <key>")
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`ci-e2e-cache: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
