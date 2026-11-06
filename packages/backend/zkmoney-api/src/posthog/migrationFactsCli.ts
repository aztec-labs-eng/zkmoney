/**
 * Sends one day's migration facts to the production PostHog project:
 * `pnpm posthog:migration-facts [--date YYYY-MM-DD] [--dry]`. The default day is yesterday, UTC.
 * Run by .github/workflows/migration-facts.yml.
 */
import "dotenv/config"

import { PosthogForwarder, resolvePosthogConfig } from "./forwarder.js"
import { migrationFactsEvent, readMigrationFacts } from "./migrationFacts.js"

const GRAFANA_URL = "https://grafana.aztec-labs.com"

export function parseMigrationFactsArgs(argv: string[], now = new Date()) {
  let date: string | undefined
  let dry = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (arg === "--dry") dry = true
    else if (arg === "--date" && !date) date = argv[++i]
    else throw new Error(`Unknown or repeated argument: ${arg}`)
  }
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("--date must be YYYY-MM-DD")
  }
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
  return { day: date ?? yesterday, backfill: date !== undefined, dry }
}

async function main(): Promise<void> {
  const { day, backfill, dry } = parseMigrationFactsArgs(process.argv.slice(2))
  const token = process.env.GRAFANA_READ_TOKEN?.trim()
  if (!token) throw new Error("GRAFANA_READ_TOKEN is required")
  const event = migrationFactsEvent(day, await readMigrationFacts({ url: GRAFANA_URL, token }, day))
  console.log(JSON.stringify(event))
  if (dry) return

  const config = resolvePosthogConfig()
  if (config?.environment !== "production") {
    throw new Error("Set OBSIDION_TIER=prod and POSTHOG_PRODUCTION_API_KEY")
  }
  const acknowledged = await new PosthogForwarder(config).sendAcknowledged([event], {
    historical: backfill,
  })
  if (!acknowledged) throw new Error("PostHog did not acknowledge the event")
}

if (process.argv[1]?.endsWith("migrationFactsCli.ts")) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
