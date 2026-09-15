/**
 * CLI for the PostHog dashboard seeder: `pnpm posthog:seed --env staging|production [--dry] [--prune]`.
 * Operator tooling — runs from a shell with a personal API key, never from the service.
 */
import "dotenv/config"

import { parseSeedArgs, seedDestination } from "./environment.js"

import { runSeed, type SeedAction } from "./seed.js"

async function main(): Promise<void> {
  const flags = parseSeedArgs(process.argv.slice(2))
  const target = seedDestination(flags.environment, process.env)
  console.log(
    `${flags.environment}: ${target.host}/project/${target.projectId}${
      flags.dry ? " (dry run)" : ""
    }`,
  )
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
