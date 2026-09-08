import "dotenv/config"
import { loadSecretsIntoEnv } from "../../../src/secrets/index.js"
import { createPool } from "../db/pool.js"
import { metricsEnvironment } from "./environment.js"
import { backfillErrorReports, parseBackfillArgs } from "./errorReportBackfill.js"

async function main() {
  const options = parseBackfillArgs(process.argv.slice(2))
  if (!process.env.OBSIDION_TIER || metricsEnvironment() !== options.environment) {
    throw new Error("Set OBSIDION_TIER explicitly to match --env; production requires prod")
  }
  await loadSecretsIntoEnv({
    environment: process.env.OBSIDION_TIER as "dev" | "staging" | "prod",
    service: "zkmoney-api",
    override: true,
  })
  const pool = createPool()
  try {
    console.log(options.environment, await backfillErrorReports(pool, options))
  } finally {
    await pool.end()
  }
}

main().catch(() => {
  console.error(
    "Error-report backfill failed; verify arguments, tier credentials and migration 008",
  )
  process.exitCode = 1
})
