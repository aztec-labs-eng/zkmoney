import { closeDb, createDb } from "../src/api/db"
import { loadDbEnv } from "../src/api/env"
import { parseFactsKey, runFactsForward } from "../src/api/factsForward"
import { createPosthogFactsSender } from "../src/api/posthog"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {}
}

const argv = process.argv.slice(2)
if (argv[0] === "--") argv.shift()

const db = await createDb(loadDbEnv())
try {
  // Deployed databases are bound to their tier's SSM key; see docs/analytics/campaign-dashboards.md.
  const loadKey = async () => parseFactsKey(process.env.FACTS_UUID_KEY, "FACTS_UUID_KEY")
  console.log(await runFactsForward(db, argv, createPosthogFactsSender(), loadKey))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await closeDb(db)
}
