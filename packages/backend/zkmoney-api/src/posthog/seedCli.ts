/**
 * CLI for the PostHog dashboard seeder: `pnpm posthog:seed [--dry] [--prune]`.
 * Operator tooling — runs from a shell with a personal API key, never from the service.
 */
import "dotenv/config"

import { runSeed, type SeedAction } from "./seed.js"

function parseArgs(argv: string[]): { dry: boolean; prune: boolean } {
  const flags = { dry: false, prune: false }
  for (const arg of argv) {
    if (arg === "--") continue
    if (arg === "--dry") flags.dry = true
    else if (arg === "--prune") flags.prune = true
    else {
      console.error(`unknown argument: ${arg} (expected --dry and/or --prune)`)
      process.exit(1)
    }
  }
  return flags
}

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    console.error(`${name} is not set`)
    process.exit(1)
  }
  return value
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv.slice(2))
  const summary = await runSeed(
    {
      // Private-API host — a separate variable from the service's ingest POSTHOG_HOST on purpose.
      host: process.env.POSTHOG_API_HOST || "https://us.posthog.com",
      projectId: requireEnv("POSTHOG_PROJECT_ID"),
      apiKey: requireEnv("POSTHOG_PERSONAL_API_KEY"),
    },
    flags,
  )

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
