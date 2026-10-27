#!/usr/bin/env node
// Local package gate: runs CI's package plan for the working tree's diff against the base merge base.

import { execFileSync, spawn } from "node:child_process"
import { existsSync, readdirSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { createPlan, packageProjects } from "./ci-plan.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const concurrency = 4
const excerptLines = 60

export function parseArgs(argv) {
  const options = { base: "origin/next", quick: false, verbose: false, dryRun: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--base") {
      const value = argv[++index]
      if (!value) throw new Error("--base requires a ref")
      options.base = value
    } else if (arg === "--quick") options.quick = true
    else if (arg === "--verbose") options.verbose = true
    else if (arg === "--dry-run") options.dryRun = true
    else if (arg === "--help") options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

/** Files that differ between the merge base with `base` and the working tree, untracked files included. */
export function changedSince(base, cwd = repoRoot) {
  const git = (args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  const mergeBase = git(["merge-base", "HEAD", base]).trim()
  const list = (args) => git(args).split("\0").filter(Boolean)
  const files = new Set([
    ...list(["diff", "--name-only", "--no-renames", "-z", mergeBase]),
    ...list(["ls-files", "--others", "--exclude-standard", "-z"]),
  ])
  return { mergeBase, files: [...files].sort() }
}

const edgeFields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]

/** Workspace packages each project depends on, restricted to `projects`. */
export function workspaceDeps(projects) {
  const names = new Set(projects.map(({ name }) => name))
  return new Map(
    projects.map(({ name, manifest }) => [
      name,
      [...new Set(edgeFields.flatMap((field) => Object.keys(manifest[field] ?? {})))].filter(
        (dep) => dep !== name && names.has(dep),
      ),
    ]),
  )
}

function dependencyClosure(names, deps) {
  const seen = new Set()
  const visit = (name) => {
    for (const dep of deps.get(name) ?? []) {
      if (!seen.has(dep)) {
        seen.add(dep)
        visit(dep)
      }
    }
  }
  for (const name of names) visit(name)
  return seen
}

const isVitestRun = (command) => /^(\w+=\S+\s+)*vitest run$/.test(command.trim())

const task = (project, kind, script, extraArgs = []) => ({
  id: `${kind} ${project.name}`,
  kind,
  package: project.name,
  path: project.path,
  script,
  extraArgs,
})

/**
 * Full mode mirrors the CI plan. Quick mode checks only the packages that own a changed file: their
 * dependency builds, their typecheck (or build when none is declared) and their Vitest `--changed` tests.
 */
export function verifyTasks(plan, projects, { quick, mergeBase }) {
  const byName = new Map(projects.map((project) => [project.name, project]))
  const deps = workspaceDeps(projects)
  let builds, checks
  if (quick) {
    const direct = plan.directPackages.map((name) => byName.get(name)).filter(Boolean)
    builds = [...dependencyClosure(plan.directPackages, deps)]
      .map((name) => byName.get(name))
      // A `--noEmit` build is a check whose dependents consume nothing from it.
      .filter(({ manifest }) => manifest.scripts?.build && !/--noEmit/.test(manifest.scripts.build))
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((project) => task(project, "build", "build"))
    checks = direct.flatMap((project) => {
      const scripts = project.manifest.scripts ?? {}
      const out = []
      if (scripts.typecheck) out.push(task(project, "typecheck", "typecheck"))
      else if (scripts.build) out.push(task(project, "typecheck", "build"))
      if (scripts.test) {
        const extra = isVitestRun(scripts.test) ? ["--changed", mergeBase] : []
        out.push(task(project, "test", "test", extra))
      }
      return out
    })
  } else {
    const fromPlan = (kind) =>
      plan.tasks[kind].map((entry) => task(byName.get(entry.package), kind, entry.script))
    builds = fromPlan("build")
    checks = [...fromPlan("test"), ...fromPlan("typecheck")]
  }
  const buildIds = new Map(builds.map((build) => [build.package, build.id]))
  for (const build of builds) {
    build.after = (deps.get(build.package) ?? []).map((dep) => buildIds.get(dep)).filter(Boolean)
  }
  // CI runs every build before any test or typecheck.
  for (const check of checks) check.after = builds.map(({ id }) => id)
  return [...builds, ...checks]
}

function newestMtime(paths) {
  let newest = 0
  for (const path of paths) {
    try {
      newest = Math.max(newest, statSync(path).mtimeMs)
    } catch {
      return Infinity
    }
  }
  return newest
}

function walkFiles(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walkFiles(path))
    else files.push(path)
  }
  return files
}

function sourceFiles(root) {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)
    .map((path) => join(root, path))
  // A directory's mtime moves when a file in it is added, removed or renamed. Builds write untracked
  // files such as `tsconfig.tsbuildinfo` at the package root, so the root itself is not an input.
  return [...files, ...new Set(files.map(dirname).filter((dir) => dir !== root))]
}

/**
 * A build is current when its newest `dist/` file is newer than every source file in the package and every
 * output of the workspace builds it depends on. A package without `dist/` is never treated as current.
 */
export function buildFreshness(root, depOutputTimes, { listSources = sourceFiles } = {}) {
  const dist = join(root, "dist")
  if (!existsSync(dist)) return { current: false }
  const output = newestMtime(walkFiles(dist))
  const input = Math.max(newestMtime(listSources(root)), ...depOutputTimes)
  return { current: output > input, output }
}

const ansi = /\x1b\[[0-9;?]*[A-Za-z]/g
const noise = /ELIFECYCLE|ERR_PNPM_RECURSIVE|^\s*$/
const errorLine =
  /error TS\d+|\berror\b|Error:|AssertionError|\bFAIL\b|✖|×|✗|Expected|Received|^\S.*\.(ts|tsx|js|mjs|cjs)$/

/** The part of a task's output that explains a failure, capped at `max` lines. */
export function excerpt(output, max = excerptLines) {
  const lines = output.replace(ansi, "").split("\n")
  let picked
  // Vitest prints every failure between this banner and its summary.
  const start = lines.findIndex((line) => /⎯ Failed (Tests|Suites) \d+ ⎯/.test(line))
  if (start >= 0) {
    const summary = lines.findIndex((line, index) => index > start && /^\s*Test Files\s/.test(line))
    const end = summary >= 0 ? summary + 2 : lines.length
    picked = lines
      .slice(start, end)
      .filter((line) => !noise.test(line) && !/node_modules\//.test(line))
  } else {
    picked = []
    for (let index = 0; index < lines.length; index++) {
      if (noise.test(lines[index]) || !errorLine.test(lines[index])) continue
      picked.push(lines[index])
      const continues = (line = "") =>
        /^\s+\S/.test(line) && !noise.test(line) && !errorLine.test(line)
      while (continues(lines[index + 1])) {
        picked.push(lines[++index])
      }
    }
    if (picked.length === 0) picked = lines.filter((line) => !noise.test(line)).slice(-30)
  }
  if (picked.length <= max) return picked
  return [...picked.slice(0, max), `... ${picked.length - max} more lines (--verbose prints all)`]
}

/** Test files Vitest reports as failed, relative to the package. */
export function failedTestFiles(output) {
  const files = new Set()
  for (const line of output.replace(ansi, "").split("\n")) {
    const match = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\b/.exec(line)
    if (match) files.add(match[1])
  }
  return [...files]
}

/** The command, run from the repository root, that reproduces a failed task. */
export function reproduce(task, output = "") {
  const files = task.kind === "test" ? failedTestFiles(output) : []
  if (files.length > 0) return `pnpm --filter ${task.package} exec vitest run ${files.join(" ")}`
  return ["pnpm", "--filter", task.package, "run", task.script, ...task.extraArgs].join(" ")
}

function runTask(task) {
  return new Promise((resolveRun) => {
    const started = Date.now()
    const child = spawn("pnpm", ["run", task.script, ...task.extraArgs], {
      cwd: resolve(repoRoot, task.path),
      env: { ...process.env, CI: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stderr.on("data", (chunk) => (output += chunk))
    child.on("error", (error) => (output += String(error)))
    child.on("close", (code) => resolveRun({ ok: code === 0, output, ms: Date.now() - started }))
  })
}

/** Runs tasks after their `after` tasks, at most `limit` at once. A task whose prerequisite failed is blocked. */
export async function schedule(tasks, execute, { limit = concurrency, onDone = () => {} } = {}) {
  const results = new Map()
  const pending = [...tasks]
  let running = 0
  return new Promise((resolveAll) => {
    const pump = () => {
      for (let index = 0; index < pending.length && running < limit; ) {
        const next = pending[index]
        const prerequisites = next.after.map((id) => results.get(id))
        if (prerequisites.some((result) => result === undefined)) {
          index++
          continue
        }
        pending.splice(index, 1)
        if (
          prerequisites.some((result) => result.status === "fail" || result.status === "blocked")
        ) {
          const result = { status: "blocked", ms: 0, output: "" }
          results.set(next.id, result)
          onDone(next, result)
          index = 0
          continue
        }
        running++
        execute(next, results).then((result) => {
          running--
          results.set(next.id, result)
          onDone(next, result)
          pump()
        })
      }
      if (pending.length === 0 && running === 0) resolveAll(results)
    }
    pump()
  })
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`

function statusLine(task, result) {
  const label = { pass: "pass", fail: "FAIL", current: "skip", blocked: "skip" }[result.status]
  const detail =
    result.status === "current"
      ? "current"
      : result.status === "blocked"
      ? "blocked by a failed build"
      : seconds(result.ms)
  return `  ${label.padEnd(5)} ${task.kind.padEnd(10)}${task.package.padEnd(36)} ${detail}`
}

const localOnlyCapabilities = new Set(["packageTasks", "sandbox"])

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(`Usage: pnpm verify [--quick] [--verbose] [--base <ref>] [--dry-run]

Runs CI's package plan for the diff between the merge base with --base (default origin/next) and the
working tree. --quick checks only the changed packages: their typecheck and Vitest --changed tests, after
any dependency build whose dist/ is stale.`)
    return
  }
  if (!existsSync(resolve(repoRoot, "node_modules")))
    throw new Error("no node_modules: run pnpm bootstrap first")

  const started = Date.now()
  const { mergeBase, files } = changedSince(options.base)
  const plan = createPlan({ files, workingTree: false })
  const projects = packageProjects()
  const tasks = verifyTasks(plan, projects, { quick: options.quick, mergeBase })
  const mode = options.quick ? "quick" : "full"
  console.log(
    `verify (${mode}): ${files.length} changed files since ${mergeBase.slice(0, 10)} (${
      options.base
    }), ` + `${plan.directPackages.length} direct packages, ${tasks.length} tasks`,
  )
  const widened = plan.workspaceGlobalFiles.length + plan.outsideWorkspaceFiles.length
  if (options.quick && widened > 0) {
    console.log(`  note: ${widened} inputs select the whole graph; run pnpm verify to cover it`)
  }
  if (options.dryRun) {
    for (const entry of tasks) console.log(`  ${reproduce(entry)}`)
    return
  }

  const projectByName = new Map(projects.map((project) => [project.name, project]))
  const deps = workspaceDeps(projects)
  const outputTimes = new Map()
  const execute = async (entry, results) => {
    if (options.quick && entry.kind === "build") {
      const depTimes = (deps.get(entry.package) ?? []).map((dep) => outputTimes.get(dep) ?? 0)
      const fresh = buildFreshness(projectByName.get(entry.package).root, depTimes)
      if (fresh.current) {
        outputTimes.set(entry.package, fresh.output)
        return { status: "current", ms: 0, output: "" }
      }
    }
    const run = await runTask(entry)
    // Only `dist/` output feeds the freshness check, so a build without one invalidates nothing.
    if (entry.kind === "build" && existsSync(resolve(repoRoot, entry.path, "dist"))) {
      outputTimes.set(entry.package, Date.now())
    }
    return { status: run.ok ? "pass" : "fail", ms: run.ms, output: run.output }
  }
  const results = await schedule(tasks, execute, {
    onDone: (entry, result) => {
      console.log(statusLine(entry, result))
      if (options.verbose && result.output) console.log(result.output.replace(ansi, ""))
    },
  })

  const failed = tasks.filter((entry) => results.get(entry.id).status === "fail")
  const blocked = tasks.filter((entry) => results.get(entry.id).status === "blocked")
  if (!options.verbose) {
    for (const entry of failed) {
      console.log(`\n--- ${entry.id} ---`)
      for (const line of excerpt(results.get(entry.id).output)) console.log(line)
    }
  }
  const total = seconds(Date.now() - started)
  if (failed.length === 0 && blocked.length === 0) {
    console.log(`verify: ${tasks.length} tasks passed in ${total}`)
  } else {
    console.log(
      `\nverify: ${failed.length} failed, ${blocked.length} blocked of ${tasks.length} tasks in ${total}`,
    )
    for (const entry of failed)
      console.log(`  reproduce: ${reproduce(entry, results.get(entry.id).output)}`)
    process.exitCode = 1
  }
  const notRun = Object.entries(plan.capabilities)
    .filter(([name, enabled]) => enabled && !localOnlyCapabilities.has(name))
    .map(([name]) => name)
  if (notRun.length > 0) console.log(`  not run locally: ${notRun.join(", ")}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`verify: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
