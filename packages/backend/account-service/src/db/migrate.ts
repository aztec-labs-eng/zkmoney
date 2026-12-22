import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { createPool } from "./pool.js"
import { resolveBlocklistDomain, seedBlocklist } from "./seed/blocklist.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

async function loadTierSecrets(): Promise<void> {
  if (!process.env.OBSIDION_TIER) return
  await loadSecretsIntoEnv({
    environment: process.env.OBSIDION_TIER as SecretsEnvironment,
    service: "account-service",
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
    console.log("All migrations complete")
    await seedBlocklistForDeployment(pool)
  } catch (error) {
    console.error("Migration failed:", error)
    process.exit(1)
  } finally {
    client.release()
    await pool.end()
  }
}

async function seedBlocklistForDeployment(pool: ReturnType<typeof createPool>): Promise<void> {
  const ensDomain = await resolveBlocklistDomain(process.env)
  if (!ensDomain) {
    if (process.env.OBSIDION_TIER) {
      throw new Error(
        "blocklist seed: the tier's profile pins no ensDomain and ENS_DOMAIN is unset",
      )
    }
    console.warn("blocklist seed skipped: no ENS_DOMAIN and no CONFIG_PROFILE_URL")
    return
  }
  const { names, inserted, skipped } = await seedBlocklist(pool, ensDomain)
  if (skipped.length > 0) {
    console.warn(
      `blocklist seed: ${skipped.length} entries outside the tag shape skipped: ${skipped.join(
        ", ",
      )}`,
    )
  }
  console.log(`blocklist seeded (ensDomain=${ensDomain}): ${names} names, ${inserted} new`)
}

migrate()
