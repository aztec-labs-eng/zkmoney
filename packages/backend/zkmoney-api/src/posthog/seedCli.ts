/**
 * CLI for the PostHog dashboard seeder:
 * `pnpm posthog:seed --env staging|production [--dry] [--prune] [--reset]`.
 * Operator tooling — runs from a shell with a personal API key, never from the service.
 */
import "dotenv/config"

import { createInterface } from "node:readline/promises"

import { parseSeedArgs, seedDestination } from "./environment.js"

import { planReset, runSeed, type ResetPlan, type SeedAction } from "./seed.js"

/** Prints the reset plan and asks the operator to type the environment name. */
async function confirmReset(plan: ResetPlan, environment: string, dry: boolean): Promise<boolean> {
  for (const d of plan.dashboards) console.log(`delete: dashboard "${d.name}"`)
  for (const i of plan.insights) console.log(`delete: insight "${i.name}"`)
  if (dry) return true
  console.warn(
    `\nWARNING: --reset deletes ALL ${plan.dashboards.length} dashboard(s) in the ${environment} project, ` +
      `including dashboards the seeder did not create, and ${plan.insights.length} insight(s) that carry ` +
      "the seed tag or a spec insight name. Bookmarked dashboard URLs will stop working.",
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

function describe(action: SeedAction): string {
  if (action.kind === "rename") return `${action.type} "${action.from}" -> "${action.name}"`
  if (action.kind === "conflict")
    return `${action.type} "${action.from}" left next to "${action.name}"`
  return `${action.type} "${action.name}"`
}

async function main(): Promise<void> {
  const flags = parseSeedArgs(process.argv.slice(2))
  const target = seedDestination(flags.environment, process.env)
  console.log(
    `${flags.environment}: ${target.host}/project/${target.projectId}${
      flags.dry ? " (dry run)" : ""
    }`,
  )
  const reset = flags.reset ? await planReset(target) : undefined
  if (reset && !(await confirmReset(reset, flags.environment, flags.dry))) {
    console.log("Aborted; nothing changed")
    process.exit(1)
  }
  const summary = await runSeed(target, {
    dry: flags.dry,
    prune: flags.prune,
    reset,
    onDeleted: (type, name) => console.log(`deleted: ${type} "${name}"`),
  })

  for (const dashboard of summary.dashboardUrls) console.log(`${dashboard.name}: ${dashboard.url}`)

  const counts = new Map<string, number>()
  for (const action of summary.actions) {
    const key = `${action.kind} ${action.type}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
    // Deletes were printed as the plan and as each landed.
    if (action.kind !== "unchanged" && action.kind !== "delete")
      console.log(`${action.kind}: ${describe(action)}`)
  }
  const line = [...counts.entries()].map(([key, n]) => `${n} ${key}`).join(", ")
  console.log(`${summary.dry ? "[dry] would apply" : "applied"}: ${line || "nothing"}`)

  const orphans = summary.actions.filter((a: SeedAction) => a.kind === "orphan")
  if (orphans.length > 0) {
    console.log(
      `${orphans.length} seeded insight(s) are no longer in the spec; --prune soft-deletes them`,
    )
  }
  const conflicts = summary.actions.filter((a: SeedAction) => a.kind === "conflict")
  if (conflicts.length > 0) {
    console.log(
      `${conflicts.length} object(s) with a former name exist next to their renamed version and ` +
        "were left alone; delete them in PostHog once nothing links to them",
    )
  }
}

main().catch((error) => {
  console.error("Seed failed:", error)
  process.exit(1)
})
