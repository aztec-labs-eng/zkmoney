import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { createPool } from "./pool.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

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
