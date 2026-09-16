/**
 * Apply SQL migrations from src/db/migrations/ in lexical order.
 *
 * Runs as a one-off ECS task on the image about to be deployed (.github/scripts/db-migrate.sh), so
 * it resolves DATABASE_URL from SSM exactly as app.ts does rather than expecting it in the task
 * definition.
 */
import { readFileSync, readdirSync } from "fs"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "@obsidion/service-runtime/secrets"
import { migrateGeneration } from "./migrateGeneration.js"
import { createPool, databaseSchema } from "./pool.js"
import { resolveBlocklistDomain, seedBlocklist } from "./seed/blocklist.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

/** No-op locally and in tests, where OBSIDION_TIER is unset and DATABASE_URL comes from .env. */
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
  const schema = databaseSchema()
  if (schema) {
    try {
      const ensDomain = await resolveBlocklistDomain(process.env)
      await migrateGeneration(pool, schema, {
        image: process.env.ACCOUNT_API_IMAGE ?? "",
        profileSha256: process.env.CONFIG_PROFILE_SHA256 ?? "",
        versionId: process.env.CONFIG_VERSION ?? "",
        ensDomain: ensDomain ?? "",
        seed: () => seedBlocklistForDeployment(pool, ensDomain),
      })
    } finally {
      await pool.end()
    }
    return
  }
  const migrationsDir = resolve(__dirname, "migrations")
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()

  // One dedicated client, as in zkmoney-api's runner: deploy-time DDL scans live tables and must
  // not die at the request pool's statement_timeout; the session-level SET covers every file.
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
          // Raw message included: this heuristic cannot tell a re-applied CREATE from a data
          // migration that silently did nothing because its table was missing.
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

/**
 * `name_blocklist` (015) is created empty and only ever filled from `seed/reservedNames.ts`, so the
 * roll seeds it here under the deployment's own wire domain. A deployed task always has a profile;
 * a local database without one is left unseeded, loudly.
 */
async function seedBlocklistForDeployment(
  pool: ReturnType<typeof createPool>,
  domain?: string,
): Promise<void> {
  const ensDomain = domain ?? (await resolveBlocklistDomain(process.env))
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
