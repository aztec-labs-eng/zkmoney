import { runAccess } from "../src/api/access"
import { closeDb, createDb } from "../src/api/db"
import { loadDbEnv } from "../src/api/env"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {}
}

const argv = process.argv.slice(2)
if (argv[0] === "--") argv.shift()

const db = await createDb(loadDbEnv())
try {
  console.log(await runAccess(db, argv))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await closeDb(db)
}
