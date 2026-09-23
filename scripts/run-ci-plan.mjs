#!/usr/bin/env node

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const taskOrder = ["build", "test", "typecheck"]

function taskCommand(tasks, script) {
  if (tasks.length === 0) return undefined
  return {
    command: "pnpm",
    args: [
      ...tasks.flatMap(({ package: packageName }) => ["--filter", packageName]),
      "-r",
      "--workspace-concurrency=4",
      "--aggregate-output",
      "--if-present",
      "run",
      script,
    ],
  }
}

export function commandsForPlan(plan) {
  if (plan.version !== 4) throw new Error(`unsupported CI plan version: ${plan.version}`)
  return taskOrder.map((script) => taskCommand(plan.tasks?.[script] ?? [], script)).filter(Boolean)
}

const quote = (value) => (/^[A-Za-z0-9_./:@=-]+$/.test(value) ? value : JSON.stringify(value))

export function formatCommand({ command, args }) {
  return [command, ...args].map(quote).join(" ")
}

function parseArgs(argv) {
  const options = { dryRun: false, cacheTests: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--plan") {
      const value = argv[++index]
      if (!value) throw new Error("--plan requires a path")
      options.planPath = value
    } else if (arg === "--dry-run") options.dryRun = true
    else if (arg === "--cache-tests") options.cacheTests = true
    else if (arg === "--help") options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function readPlan(options) {
  if (options.planPath) return JSON.parse(readFileSync(resolve(options.planPath), "utf8"))
  if (process.env.CI_PLAN_JSON) return JSON.parse(process.env.CI_PLAN_JSON)
  throw new Error("provide --plan <path> or CI_PLAN_JSON")
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log("Usage: node scripts/run-ci-plan.mjs [--plan <path>] [--dry-run] [--cache-tests]")
    return
  }

  const plan = readPlan(options)
  const commands = commandsForPlan(plan)
  if (commands.length === 0) {
    console.log("CI package plan has no declared tasks")
    return
  }

  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)))
  const run = (invocation) => {
    console.log(`\n> ${formatCommand(invocation)}`)
    if (!options.dryRun) {
      execFileSync(invocation.command, invocation.args, {
        cwd: repoRoot,
        env: { ...process.env, CI: "true" },
        stdio: "inherit",
      })
    }
  }
  for (const invocation of commands) {
    if (
      invocation.args.at(-1) === "test" &&
      options.cacheTests &&
      !options.dryRun &&
      process.env.GITHUB_ACTIONS === "true"
    ) {
      const [{ nonMobileProjects }, { runCachedTests }, cache] = await Promise.all([
        import("./ci-plan.mjs"),
        import("./ci-test-cache.mjs"),
        import("@actions/cache"),
      ])
      await runCachedTests(plan.tasks.test, {
        projects: nonMobileProjects(),
        repoRoot,
        cache,
        run: async (tasks) => run(taskCommand(tasks, "test")),
      })
    } else run(invocation)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`run-ci-plan: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
