#!/usr/bin/env node
// Counts the wallet packages' lines at two revisions, in three buckets: app source, storage
// migrations (any path with a `/storageMigrations/` segment) and tests.
// Usage: node scripts/slice-loc.mjs --base <rev> [--head <rev>] [--json]
// Without --head it counts the working tree, untracked files included.
// Tests: `node --test scripts/slice-loc.test.mjs`.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { parseArgs } from "node:util"

const { values: args } = parseArgs({
  options: { base: { type: "string" }, head: { type: "string" }, json: { type: "boolean" } },
})
if (!args.base) {
  console.error("usage: node scripts/slice-loc.mjs --base <rev> [--head <rev>] [--json]")
  process.exit(2)
}

// Paths are the repository's, wherever the caller runs.
process.chdir(execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim())

const PACKAGES = ["front-core", "web-wallet", "passkey-web", "wallet-features"]
const BUCKETS = ["app", "storageMigrations", "tests"]
const LABELS = { app: "app source", storageMigrations: "storage migrations", tests: "tests" }
const CODE = /\.(ts|tsx|mjs|js|css)$/
const isTest = (f) => /\/(test|e2e)\/|\.test\.tsx?$|\.spec\.ts$/.test(f)
const bucketOf = (f) =>
  isTest(f) ? "tests" : f.includes("/storageMigrations/") ? "storageMigrations" : "app"
const packageOf = (f) => PACKAGES.find((p) => f.startsWith(`packages/${p}/`))

const git = (args, input) => execFileSync("git", args, { input, maxBuffer: 1 << 29 })
const lines = (text) =>
  text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
const paths = PACKAGES.map((p) => `packages/${p}`)

// Lines per file at a revision, or in the working tree when `rev` is undefined.
function countAt(rev) {
  const counts = new Map()
  if (rev === undefined) {
    const files = git(["ls-files", "--cached", "--others", "--exclude-standard", "--", ...paths])
      .toString("utf8")
      .split("\n")
    for (const f of new Set(files))
      if (CODE.test(f) && existsSync(f)) counts.set(f, lines(readFileSync(f, "utf8")))
    return counts
  }
  const files = git(["ls-tree", "-r", "--name-only", rev, "--", ...paths])
    .toString("utf8")
    .split("\n")
    .filter((f) => CODE.test(f))
  if (files.length === 0) return counts
  const out = git(["cat-file", "--batch"], files.map((f) => `${rev}:${f}`).join("\n") + "\n")
  let at = 0
  for (const f of files) {
    const eol = out.indexOf(10, at)
    const size = Number(out.subarray(at, eol).toString().split(" ")[2])
    counts.set(f, lines(out.subarray(eol + 1, eol + 1 + size).toString("utf8")))
    at = eol + 1 + size + 1
  }
  return counts
}

const empty = () => Object.fromEntries(BUCKETS.map((b) => [b, { base: 0, head: 0, delta: 0 }]))
const report = Object.fromEntries([...PACKAGES, "total"].map((p) => [p, empty()]))
for (const [side, rev] of [
  ["base", args.base],
  ["head", args.head],
])
  for (const [f, n] of countAt(rev)) {
    const bucket = bucketOf(f)
    report[packageOf(f)][bucket][side] += n
    report.total[bucket][side] += n
  }
for (const pkg of Object.values(report))
  for (const bucket of Object.values(pkg)) bucket.delta = bucket.head - bucket.base

const head = args.head ?? "working tree"
if (args.json) console.log(JSON.stringify({ base: args.base, head, ...report }, null, 2))
else {
  console.log(`base ${args.base}, head ${head}`)
  const width = Math.max(...PACKAGES.map((p) => p.length)) + 2
  const row = (name, label, ...cols) =>
    console.log(
      name.padEnd(width) + label.padEnd(20) + cols.map((c) => `${c}`.padStart(8)).join(""),
    )
  row("", "", "base", "head", "delta")
  for (const [name, pkg] of Object.entries(report))
    for (const [i, bucket] of BUCKETS.entries()) {
      const { base, head, delta } = pkg[bucket]
      row(i === 0 ? name : "", LABELS[bucket], base, head, delta > 0 ? `+${delta}` : delta)
    }
}
