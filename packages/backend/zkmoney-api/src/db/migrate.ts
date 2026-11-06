/**
 * Apply SQL migrations from src/db/migrations/ in lexical order. Every statement is guarded with
 * `IF NOT EXISTS`, so re-running is a no-op. Mirrors account-service/src/db/migrate.ts.
 *
 * Runs as a one-off ECS task on the image about to be deployed (packages/tooling/deployctl/bash/backend/run_db_migration.sh), so
 * it resolves DATABASE_URL from SSM exactly as app.ts does rather than expecting it in the task
 * definition.
 */
import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { createPool } from "./pool.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

/** No-op locally and in tests, where OBSIDION_TIER is unset and DATABASE_URL comes from .env. */
async function loadTierSecrets(): Promise<void> {
  if (!process.env.OBSIDION_TIER) return
  await loadSecretsIntoEnv({
    environment: process.env.OBSIDION_TIER as SecretsEnvironment,
    service: "zkmoney-api",
  })
}

async function migrate() {
  await loadTierSecrets()
  const pool = createPool()
  const migrationsDir = resolve(__dirname, "migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  // One dedicated client: deploy-time DDL (index builds, constraint validation) scans live tables
  // and must not die at the request pool's 5s statement_timeout; the session-level SET covers
  // every file.
  const client = await pool.connect()
  try {
    await client.query("SET statement_timeout = 0")
    for (const file of files) {
      await client.query(readFileSync(resolve(migrationsDir, file), "utf-8"))
      console.log(`Migration ${file} applied`)
    }
    console.log("All migrations complete")
  } catch (error) {
    console.error("Migration failed:", error)
    process.exit(1)
  } finally {
    client.release()
    await pool.end()
  }
}

migrate()
