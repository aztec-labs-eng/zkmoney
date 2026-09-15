import "dotenv/config"
import { loadSecretsIntoEnv } from "@obsidion/service-runtime/secrets"
import { createPool } from "../db/pool.js"
import {
  backfillErrorReports,
  parseBackfillArgs,
  backfillTier,
  BackfillUsageError,
  backfillErrorMessage,
} from "./errorReportBackfill.js"

async function main() {
  const options = parseBackfillArgs(process.argv.slice(2))
  const tier = backfillTier(options.environment)
  await loadSecretsIntoEnv({
    environment: tier,
    service: "zkmoney-api",
    override: true,
  })
  if (!process.env.DATABASE_URL)
    throw new BackfillUsageError("DATABASE_URL is required (see .env.example)")
  const pool = createPool()
  try {
    console.log(options.environment, await backfillErrorReports(pool, options))
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  console.error(backfillErrorMessage(error))
  process.exitCode = 1
})
