// `pnpm db:reset` — full reset of the database selected by env (DATABASE_URL if set, the local
// SQLite file otherwise): drops every table with a proper cascade, then re-runs all migrations.
// Deliberately unautomatable: it takes no flags and refuses to run without an interactive
// terminal, so the only way through is typing the confirmation by hand.
import readline from "node:readline/promises"
import { closeDb, createDb } from "./db"
import { loadDbEnv } from "./env"
import { dropAllTables, migrate } from "./migrate"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {
    // optional
  }
}

if (process.argv.length > 2) {
  console.error("db:reset takes no arguments; confirmation is interactive only")
  process.exit(1)
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("db:reset needs an interactive terminal; it will not read a piped confirmation")
  process.exit(1)
}

// Same explicit unpooled override as db:migrate.
const env = loadDbEnv()
const unpooledUrl = process.env.DATABASE_URL_UNPOOLED?.trim()
const databaseUrl = unpooledUrl || env.databaseUrl

function describeTarget(): string {
  if (!unpooledUrl && env.rdsProxy)
    return `postgres proxy ${env.rdsProxy.host}/${env.rdsProxy.database}`
  if (!databaseUrl) return `sqlite ${env.sqlitePath}`
  try {
    const url = new URL(databaseUrl)
    return `postgres ${url.hostname}${url.pathname}`
  } catch {
    return "postgres (unparseable DATABASE_URL)"
  }
}

console.log(`Target: ${describeTarget()}`)
console.log("This DROPS EVERY TABLE and re-runs all migrations. All data is lost.")
const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
// Ctrl+D / Ctrl+C reject the question; both are an abort, not a crash.
const answer = await rl.question('Type "reset" to continue: ').catch(() => null)
rl.close()
if (answer?.trim() !== "reset") {
  console.log("aborted, nothing touched")
  process.exit(1)
}

const db = await createDb(
  unpooledUrl ? { ...env, databaseUrl: unpooledUrl, rdsProxy: undefined } : env,
)
try {
  const dropped = await dropAllTables(db)
  console.log(dropped.length > 0 ? `dropped: ${dropped.join(", ")}` : "no tables to drop")
  const ran = await migrate(db)
  console.log(`applied ${db.kind} migrations: ${ran.join(", ")}`)
} finally {
  await closeDb(db)
}
