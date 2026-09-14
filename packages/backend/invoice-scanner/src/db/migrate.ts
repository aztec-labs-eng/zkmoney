/**
 * The service's migration CLI: the auth tables under src/db/migrations, then the invoice tables the
 * store lane owns. One command has to create every table, or a deploy brings up a service that can
 * connect a mailbox and not store what it finds.
 *
 * Idempotent — each file uses `IF NOT EXISTS`, and any `already exists` / `does not exist` error is
 * treated as a skip. Mirrors account-service/src/db/migrate.ts, including resolving DATABASE_URL
 * from SSM the way app.ts does, because it runs as a one-off task on the image about to be deployed.
 */
import dotenv from "dotenv"
import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { applyMigrations } from "../store/migrate.js"
import { createPool } from "./pool.js"

dotenv.config({ path: [".env", "../.env"] })

const __dirname = dirname(fileURLToPath(import.meta.url))

async function loadTierSecrets(): Promise<void> {
  if (!process.env.OBSIDION_TIER) return
  await loadSecretsIntoEnv({
    environment: process.env.OBSIDION_TIER as SecretsEnvironment,
    service: "invoice-scanner",
  })
}

async function migrate() {
  await loadTierSecrets()
  const pool = createPool()
  const migrationsDir = resolve(__dirname, "migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  // Deploy-time DDL scans live tables and must not die at the request pool's statement_timeout.
  const client = await pool.connect()
  try {
    await client.query("SET statement_timeout = 0")
    for (const file of files) {
      const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
      try {
        await client.query(sql)
        console.log(`Migration ${file} applied successfully`)
      } catch (err: any) {
        if (err.message?.includes("already exists") || err.message?.includes("does not exist")) {
          console.log(`Migration ${file} already applied, skipping — ${err.message}`)
        } else {
          throw err
        }
      }
    }
    await applyMigrations(pool)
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
