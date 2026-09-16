import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { Pool } from "pg"

export async function migrateGeneration(
  pool: Pool,
  schema: string,
  completion?: {
    image: string
    profileSha256: string
    versionId: string
    ensDomain: string
    seed: () => Promise<void>
  },
): Promise<void> {
  if (completion)
    assertIdentity(
      completion.image,
      completion.profileSha256,
      completion.versionId,
      completion.ensDomain,
    )
  if (!/^account_[a-z0-9_]{1,55}$/.test(schema))
    throw new Error("Invalid account generation schema")
  const client = await pool.connect()
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [schema])
    await client.query("SET statement_timeout = 0")
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
    await client.query(`SET search_path TO "${schema}"`)
    const tables = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = $1", [
      schema,
    ])
    if (tables.rows.length && !tables.rows.some((row) => row.tablename === "schema_migrations")) {
      throw new Error("The account generation schema has unowned tables")
    }
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL)",
    )
    if (completion) {
      await client.query(
        "CREATE TABLE IF NOT EXISTS generation_readiness (singleton boolean PRIMARY KEY CHECK (singleton), image text NOT NULL, profile_sha256 text NOT NULL, version_id text NOT NULL, ens_domain text NOT NULL)",
      )
      await client.query("DELETE FROM generation_readiness")
    }
    const directory = fileURLToPath(new URL("./migrations/", import.meta.url))
    for (const name of readdirSync(directory)
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      const sql = readFileSync(new URL(`./migrations/${name}`, import.meta.url), "utf8")
      const sha256 = createHash("sha256").update(sql).digest("hex")
      const previous = await client.query("SELECT sha256 FROM schema_migrations WHERE name = $1", [
        name,
      ])
      if (previous.rows.length) {
        if (previous.rows[0].sha256 !== sha256)
          throw new Error(`Account migration ${name} changed after application`)
        continue
      }
      const concurrentIndex = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY/i
      if (concurrentIndex.test(sql) && name !== "009_sponsorship_quota_unsettled_idx.sql") {
        throw new Error(
          `Account migration ${name} needs an explicit concurrent-index execution policy`,
        )
      }
      await client.query("BEGIN")
      try {
        await client.query(
          name === "009_sponsorship_quota_unsettled_idx.sql"
            ? sql.replace("CREATE INDEX CONCURRENTLY", "CREATE INDEX")
            : sql,
        )
        await client.query("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [
          name,
          sha256,
        ])
        await client.query("COMMIT")
      } catch (error) {
        await client.query("ROLLBACK")
        throw error
      }
    }
    if (completion) {
      await completion.seed()
      await client.query(
        "INSERT INTO generation_readiness (singleton, image, profile_sha256, version_id, ens_domain) VALUES (true, $1, $2, $3, $4)",
        [completion.image, completion.profileSha256, completion.versionId, completion.ensDomain],
      )
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [schema])
    } finally {
      client.release(true)
    }
  }
}

function assertIdentity(
  image: string,
  profileSha256: string,
  versionId: string,
  ensDomain: string,
): void {
  if (
    !/^[a-z0-9./_-]+@sha256:[0-9a-f]{64}$/.test(image) ||
    !/^[0-9a-f]{64}$/.test(profileSha256) ||
    !versionId ||
    !ensDomain
  )
    throw new Error("Generation readiness requires a pinned image and profile checksum")
}

export async function assertGenerationReady(
  pool: Pool,
  image: string,
  profileSha256: string,
  versionId: string,
  ensDomain: string,
): Promise<void> {
  assertIdentity(image, profileSha256, versionId, ensDomain)
  const result = await pool.query(
    "SELECT image, profile_sha256, version_id, ens_domain FROM generation_readiness WHERE singleton = true",
  )
  if (
    result.rows.length !== 1 ||
    result.rows[0].image !== image ||
    result.rows[0].profile_sha256 !== profileSha256 ||
    result.rows[0].version_id !== versionId ||
    result.rows[0].ens_domain !== ensDomain
  )
    throw new Error(
      "The generation migration and seed have not completed for this image and profile",
    )
}
