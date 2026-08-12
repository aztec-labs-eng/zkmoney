// `pnpm db:migrate` — applies pending migrations to the database selected by
// env: DATABASE_URL (PostgreSQL) if set, the local SQLite file otherwise.
import { closeDb, createDb } from "./db"
import { loadDbEnv } from "./env"
import { migrate } from "./migrate"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {
    // optional
  }
}

const env = loadDbEnv()
// Prefer a direct (unpooled) URL when the env offers one, like Neon's
// DATABASE_URL_UNPOOLED: the runner's session advisory lock needs one
// backend for the whole run, which a transaction-mode pooler can't promise.
const databaseUrl = process.env.DATABASE_URL_UNPOOLED?.trim() || env.databaseUrl
const db = await createDb({ ...env, databaseUrl })
try {
  const ran = await migrate(db)
  console.log(
    ran.length > 0
      ? `applied ${db.kind} migrations: ${ran.join(", ")}`
      : `${db.kind} schema up to date`,
  )
} finally {
  await closeDb(db)
}
