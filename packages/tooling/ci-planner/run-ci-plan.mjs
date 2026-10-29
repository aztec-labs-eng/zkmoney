#!/usr/bin/env node

import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { workspaceProjects } from "./ci-plan.mjs"

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)))
const taskOrder = ["build", "test", "typecheck"]
const concurrency = 4

const taskId = (script, packageName) => `${script} ${packageName}`

export function workspaceDependencies(projects) {
  const names = new Set(projects.map(({ name }) => name))
  return new Map(
    projects.map(({ name, manifest }) => [
      name,
      Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
        ...manifest.peerDependencies,
      }).filter((dependency) => names.has(dependency)),
    ]),
  )
}

function reachable(name, dependenciesByName) {
  const seen = new Set()
  const stack = [...(dependenciesByName.get(name) ?? [])]
  while (stack.length > 0) {
    const next = stack.pop()
    if (seen.has(next)) continue
    seen.add(next)
    stack.push(...(dependenciesByName.get(next) ?? []))
  }
  seen.delete(name)
  return seen
}

// A task needs the builds of its dependencies. Test and typecheck also need their own build.
export function tasksForPlan(plan, dependenciesByName) {
  if (plan.version !== 7) throw new Error(`unsupported CI plan version: ${plan.version}`)
  const builds = new Set((plan.tasks?.build ?? []).map(({ package: name }) => name))
  return taskOrder.flatMap((script) =>
    (plan.tasks?.[script] ?? []).map(({ package: name }) => {
      const needs = [...reachable(name, dependenciesByName)]
      if (script !== "build") needs.push(name)
      return {
        id: taskId(script, name),
        package: name,
        script,
        needs: needs
          .filter((dependency) => builds.has(dependency))
          .map((dependency) => taskId("build", dependency)),
      }
    }),
  )
}

export function formatCommand(task) {
  return `pnpm --filter ${task.package} run ${task.script}`
}

// Runs each phase to completion. A failed task skips only the tasks that need its output.
export async function runTasks(tasks, runTask, { log = console.log } = {}) {
  const results = new Map()
  for (const script of taskOrder) {
    const pending = tasks.filter((task) => task.script === script)
    const running = new Map()
    while (pending.length > 0 || running.size > 0) {
      // A skip can unblock a task earlier in the list, so only a pass that moves nothing is stuck.
      let progressed = false
      for (const task of [...pending]) {
        if (running.size >= concurrency) break
        if (!task.needs.every((need) => results.has(need))) continue
        pending.splice(pending.indexOf(task), 1)
        progressed = true
        const blocker = task.needs.find((need) => results.get(need).status !== "passed")
        if (blocker) {
          results.set(task.id, { status: "skipped", cause: results.get(blocker).cause ?? blocker })
          log(`\n> skip ${task.id}: needs ${blocker}`)
          continue
        }
        running.set(
          task.id,
          runTask(task).then((code) => {
            running.delete(task.id)
            results.set(task.id, code === 0 ? { status: "passed" } : { status: "failed", code })
          }),
        )
      }
      if (running.size === 0 && pending.length > 0 && !progressed)
        throw new Error(`unrunnable tasks: ${pending.map(({ id }) => id)}`)
      if (running.size > 0) await Promise.race(running.values())
    }
  }
  return results
}

export function summarize(tasks, results) {
  const failed = tasks.filter(({ id }) => results.get(id)?.status === "failed")
  const skipped = tasks.filter(({ id }) => results.get(id)?.status === "skipped")
  const lines = [
    `\nCI package plan: ${tasks.length - failed.length - skipped.length} passed, ${
      failed.length
    } failed, ${skipped.length} skipped`,
  ]
  for (const { id } of failed) lines.push(`  failed  ${id} (exit ${results.get(id).code})`)
  for (const { id } of skipped) lines.push(`  skipped ${id} (blocked by ${results.get(id).cause})`)
  return { failed, lines }
}

function spawnTask(task) {
  return new Promise((done) => {
    const child = spawn("pnpm", ["--filter", task.package, "run", task.script], {
      cwd: repoRoot,
      env: { ...process.env, CI: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const output = []
    const finish = (status) => {
      process.stdout.write(`\n> ${formatCommand(task)} (exit ${status})\n${Buffer.concat(output)}`)
      done(status)
    }
    child.stdout.on("data", (chunk) => output.push(chunk))
    child.stderr.on("data", (chunk) => output.push(chunk))
    child.once("error", (error) => {
      output.push(Buffer.from(`${error.message}\n`))
      child.removeAllListeners("close")
      finish(127)
    })
    child.on("close", (code) => finish(code ?? 1))
  })
}

function parseArgs(argv) {
  const options = { dryRun: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--plan") {
      const value = argv[++index]
      if (!value) throw new Error("--plan requires a path")
      options.planPath = value
    } else if (arg === "--dry-run") options.dryRun = true
    else if (arg === "--help") options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

export function readPlan(options, env = process.env) {
  if (options.planPath) return JSON.parse(readFileSync(resolve(options.planPath), "utf8"))
  if (env.CI_PLAN_TASKS) {
    return { version: Number(env.CI_PLAN_VERSION), tasks: JSON.parse(env.CI_PLAN_TASKS) }
  }
  throw new Error("provide --plan <path> or CI_PLAN_VERSION and CI_PLAN_TASKS")
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log("Usage: pnpm ci:run-plan [--plan <path>] [--dry-run]")
    return
  }

  const tasks = tasksForPlan(readPlan(options), workspaceDependencies(workspaceProjects()))
  if (tasks.length === 0) {
    console.log("CI package plan has no declared tasks")
    return
  }
  if (options.dryRun) {
    for (const task of tasks)
      console.log(
        `${formatCommand(task)}${task.needs.length ? `  # needs ${task.needs.join(", ")}` : ""}`,
      )
    return
  }

  const results = await runTasks(tasks, spawnTask)
  const { failed, lines } = summarize(tasks, results)
  console.log(lines.join("\n"))
  if (process.env.GITHUB_ACTIONS)
    for (const { id } of failed) console.log(`::error title=Package task failed::${id}`)
  if (failed.length > 0) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`run-ci-plan: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
