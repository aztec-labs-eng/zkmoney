#!/usr/bin/env node

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { ciMatrix } from "../../packages/e2e-harness/src/ci-matrix.mjs"
import { suites } from "../../packages/e2e-harness/src/suites.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const markerRoot = ".context/e2e-test-cache"
const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]

// Index entries identify the checkout being tested and include the pinned Oxide gitlink without
// hashing generated build output or an untracked submodule worktree.
export function gitIndexEntries(root = repoRoot) {
  return execFileSync("git", ["ls-files", "--stage", "-z"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const match = /^(\d+) ([0-9a-f]+) 0\t(.+)$/s.exec(record)
      if (!match) throw new Error(`unexpected git index entry: ${record}`)
      return { mode: match[1], oid: match[2], path: match[3] }
    })
}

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

function packageClosure(name, projects) {
  const byName = new Map(projects.map((project) => [project.name, project]))
  if (!byName.has(name)) throw new Error(`E2E cache owner is not in the workspace: ${name}`)
  const seen = new Set()
  const visit = (packageName) => {
    if (seen.has(packageName)) return
    seen.add(packageName)
    const manifest = byName.get(packageName).manifest
    for (const field of dependencyFields) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (byName.has(dependency)) visit(dependency)
      }
    }
  }
  visit(name)
  return seen
}

function suiteSourcePath(suite) {
  return suite.runner === "playwright"
    ? `packages/web-wallet/e2e/${suite.path}`
    : `packages/sdk/${suite.path}`
}

export function e2eShardKey(shard, projects, entries) {
  const ownerName = "@obsidion/ci-sandbox-e2e"
  const ownerPath = "packages/ci/sandbox-e2e"
  const closure = packageClosure(ownerName, projects)
  const owners = [...projects].sort((a, b) => b.path.length - a.path.length)
  const allSpecs = new Set(suites.map(suiteSourcePath))
  const selectedSpecs = new Set(
    suites
      .filter((suite) =>
        shard.name === "canary" ? suite.canary : suite.phase === (shard.mode || "isolated"),
      )
      .map(suiteSourcePath),
  )
  const prefix = "sandbox-e2e-v1"
  const hash = createHash("sha256")
  for (const value of [
    prefix,
    ownerName,
    shard.name,
    shard.mode,
    shard.specs,
    "linux",
    "x64",
    "22",
  ])
    hash.update(`${value}\0`)

  let ownerManifestFound = false
  for (const entry of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
    const owner = owners.find(({ path }) => entry.path.startsWith(`${path}/`))
    if (owner ? !closure.has(owner.name) : entry.path.startsWith("packages/mobile/")) continue
    if (entry.path.startsWith("docs/")) continue
    if (allSpecs.has(entry.path) && !selectedSpecs.has(entry.path)) continue
    if (entry.path === `${ownerPath}/package.json`) ownerManifestFound = true
    hash.update(`${entry.path}\0${entry.mode}\0${entry.oid}\0`)
  }
  if (!ownerManifestFound) throw new Error(`E2E cache owner manifest is missing: ${ownerPath}`)
  const ownerId = createHash("sha256").update(ownerName).digest("hex").slice(0, 16)
  return `${prefix}-${ownerId}-${hash.digest("hex")}`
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
