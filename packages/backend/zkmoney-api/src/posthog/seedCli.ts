/**
 * CLI for the PostHog dashboard seeder:
 * `pnpm posthog:seed --env staging|production [--dry] [--prune] [--reset]`.
 * Operator tooling — runs from a shell with a personal API key, never from the service.
 */
import "dotenv/config"

import { createInterface } from "node:readline/promises"

import { parseSeedArgs, seedDestination } from "./environment.js"

import { runSeed, type SeedAction, type SeedTarget } from "./seed.js"

/** Lists what --reset would delete and asks the operator to type the environment name. */
async function confirmReset(target: SeedTarget, environment: string): Promise<boolean> {
  const plan = await runSeed(target, { dry: true, reset: true })
  const deletes = plan.actions.filter((a) => a.kind === "delete")
  for (const action of deletes) console.log(`delete: ${action.type} "${action.name}"`)
  const dashboards = deletes.filter((a) => a.type === "dashboard").length
  const insights = deletes.length - dashboards
  console.warn(
    `\nWARNING: --reset deletes ALL ${dashboards} dashboard(s) in the ${environment} project, ` +
      `including dashboards the seeder did not create, and ${insights} seeded insight(s). ` +
      "Bookmarked dashboard URLs will stop working.",
  )
  if (!process.stdin.isTTY) {
    console.error("--reset needs an interactive terminal to confirm")
    return false
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await rl.question(`Type "${environment}" to continue: `)).trim() === environment
  } finally {
    rl.close()
  }
}

async function main(): Promise<void> {
  const flags = parseSeedArgs(process.argv.slice(2))
  const target = seedDestination(flags.environment, process.env)
  console.log(
    `${flags.environment}: ${target.host}/project/${target.projectId}${
      flags.dry ? " (dry run)" : ""
    }`,
  )
  if (flags.reset && !flags.dry && !(await confirmReset(target, flags.environment))) {
    console.log("Aborted; nothing changed")
    process.exit(1)
  }
  const summary = await runSeed(target, flags)

  for (const dashboard of summary.dashboardUrls) console.log(`${dashboard.name}: ${dashboard.url}`)

  const counts = new Map<string, number>()
  for (const action of summary.actions) {
    const key = `${action.kind} ${action.type}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (action.kind !== "unchanged") console.log(`${action.kind}: ${action.type} "${action.name}"`)
  }
  const line = [...counts.entries()].map(([key, n]) => `${n} ${key}`).join(", ")
  console.log(`${summary.dry ? "[dry] would apply" : "applied"}: ${line || "nothing"}`)

  const orphans = summary.actions.filter((a: SeedAction) => a.kind === "orphan")
  if (orphans.length > 0) {
    console.log(
      `${orphans.length} seeded insight(s) are no longer in the spec; --prune soft-deletes them`,
    )
  }
}

main().catch((error) => {
  console.error("Seed failed:", error)
  process.exit(1)
})
