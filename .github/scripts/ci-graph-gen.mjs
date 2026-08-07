#!/usr/bin/env node
/**
 * Writes ci-graph.generated.mjs — the half of the CI graph nobody should hand-maintain.
 *
 * Two sources, both already the truth:
 *   1. The root and packages/mobile pnpm workspaces. Every package is a unit owning its
 *      directory; its deps are its workspace:/link:/file: specifiers, with the nested
 *      workspace's pnpm.overrides applied.
 *   2. Every .github workflow and composite action, and the scripts and actions it names.
 *      A workflow file is a unit that depends on what it invokes, so editing a script books
 *      the suites that run it — no hand-written CI-to-suite map to drift out of date.
 *
 *   node .github/scripts/ci-graph-gen.mjs            # write
 *   node .github/scripts/ci-graph-gen.mjs --check    # fail if the checked-in file is stale
 */

import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
const OUT = join(ROOT, ".github/scripts/ci-graph.generated.mjs")
const MOBILE = "packages/mobile"
const abs = (p) => join(ROOT, p)

// ── 1. Workspace packages ───────────────────────────────────────────────────────────────────

/** Both workspace files are flat `- path` lists; a regex keeps this script dependency-free. */
const members = (file) =>
  readFileSync(abs(file), "utf8")
    .split("\n")
    .filter((l) => /^\s*-\s+\S/.test(l))
    .map((l) => l.replace(/^\s*-\s*/, "").trim())
    .filter((l) => !l.startsWith("#"))

const pkgs = new Map() // `${workspace}:${name}` -> unit
for (const [ws, root] of [
  ["root", "."],
  ["mobile", MOBILE],
]) {
  for (const m of members(join(root, "pnpm-workspace.yaml"))) {
    const dir = root === "." ? m : join(root, m)
    if (!existsSync(abs(join(dir, "package.json")))) continue
    const p = JSON.parse(readFileSync(abs(join(dir, "package.json")), "utf8"))
    pkgs.set(`${ws}:${p.name}`, {
      dir,
      ws,
      name: p.name,
      deps: { ...p.dependencies, ...p.devDependencies, ...p.peerDependencies },
    })
  }
}

const byDir = (dir) => [...pkgs.values()].find((u) => u.dir === dir.replace(/\/$/, ""))

/** Inside the mobile workspace, pnpm.overrides decides what a specifier actually resolves to. */
const overrides =
  JSON.parse(readFileSync(abs(join(MOBILE, "package.json")), "utf8")).pnpm?.overrides ?? {}

const resolve = (from, name, spec) => {
  if (/^(link|file):/.test(spec)) return byDir(join(from.dir, spec.replace(/^(link|file):/, "")))
  if (!/^workspace:/.test(spec)) return null
  if (from.ws === "mobile") {
    // An override is either a path to the wrapper ("workspace:../obsidion/sdk-mobile") or a
    // bare "workspace:*", which just means the nested member of that name. Only the first form
    // resolves by directory; the second falls through to the name lookup below.
    const o = overrides[name]?.replace(/^workspace:/, "")
    if (o?.includes("/")) {
      const hit = byDir(join(MOBILE, o.replace(/^\.\.\//, "")))
      if (hit) return hit
    }
    if (pkgs.get(`mobile:${name}`)) return pkgs.get(`mobile:${name}`)
  }
  return pkgs.get(`root:${name}`) ?? pkgs.get(`mobile:${name}`)
}

const workspaceUnits = [...pkgs.values()]
  .sort((a, b) => a.dir.localeCompare(b.dir))
  .map((u) => {
    const deps = new Set()
    for (const [name, spec] of Object.entries(u.deps)) {
      const t = resolve(u, name, String(spec))
      if (t && t.dir !== u.dir) deps.add(t.dir)
    }
    return { id: u.dir, pkg: u.name, deps: [...deps].sort() }
  })

// ── 2. Workflows and composite actions ──────────────────────────────────────────────────────

const WF = ".github/workflows"
const SC = ".github/scripts"
const AC = ".github/actions"

const scripts = readdirSync(abs(SC)).map((f) => `${SC}/${f}`)
const actions = readdirSync(abs(AC)).map((d) => `${AC}/${d}`)

/** What a workflow invokes is written in its own text — read it rather than restate it. */
const invokes = (file) => {
  const src = readFileSync(abs(file), "utf8")
  return [
    ...scripts.filter((s) => src.includes(s.slice(SC.length + 1))),
    ...actions.filter((a) => src.includes(a)),
  ].sort()
}

const ciUnits = [
  ...actions.map((a) => ({
    id: a,
    deps: invokes(
      existsSync(abs(join(a, "action.yml"))) ? join(a, "action.yml") : join(a, "action.yaml"),
    ),
  })),
  ...readdirSync(abs(WF))
    .sort()
    .map((f) => ({ id: `${WF}/${f}`, deps: invokes(`${WF}/${f}`) })),
]

// ── 3. Emit ─────────────────────────────────────────────────────────────────────────────────

const entry = (u) =>
  `  ${JSON.stringify(u.id)}: { ${u.pkg ? `pkg: ${JSON.stringify(u.pkg)}, ` : ""}deps: [${u.deps
    .map((d) => JSON.stringify(d))
    .join(", ")}] },`

const count = workspaceUnits.length

const body = `// GENERATED — do not edit. Regenerate: node .github/scripts/ci-graph-gen.mjs
//
// ${count} workspace packages across the root and packages/mobile workspaces. A unit id is the
// package directory, which is also the path prefix it owns. deps follow workspace:/link:/file:
// specifiers, with packages/mobile/package.json's pnpm.overrides applied.

export const WORKSPACE_UNITS = {
${workspaceUnits.map(entry).join("\n")}
}

// Each workflow and composite action, and the .github assets its own text names.

export const CI_UNITS = {
${ciUnits.map(entry).join("\n")}
}

export const CI_LEAVES = [
${scripts.map((s) => `  ${JSON.stringify(s)},`).join("\n")}
]
`

if (process.argv.includes("--check")) {
  const have = existsSync(OUT) ? readFileSync(OUT, "utf8") : ""
  if (have === body) {
    console.log("ci-graph.generated.mjs is up to date")
    process.exit(0)
  }
  console.error("ci-graph.generated.mjs is stale — run node .github/scripts/ci-graph-gen.mjs")
  process.exit(1)
}

writeFileSync(OUT, body)
console.log(`wrote ${OUT} — ${workspaceUnits.length} packages, ${ciUnits.length} workflows/actions`)
