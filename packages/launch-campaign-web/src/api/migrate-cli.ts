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
// Prefer an explicitly supplied unpooled URL. RDS Proxy safely pins the session advisory lock.
const unpooledUrl = process.env.DATABASE_URL_UNPOOLED?.trim()
const db = await createDb(
  unpooledUrl ? { ...env, databaseUrl: unpooledUrl, rdsProxy: undefined } : env,
)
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
