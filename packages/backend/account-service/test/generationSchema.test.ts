import { afterAll, beforeAll, expect, it } from "vitest"
import pg from "pg"
import { createApp } from "../app.js"
import { domainOnlyConfig } from "./harness/config.js"
import { withServer } from "./harness/withServer.js"
import type { ProfileProvenance } from "../src/profileBoot.js"
import { createPool, createLimiterPool } from "../src/db/pool.js"
import { assertGenerationReady, migrateGeneration } from "../src/db/migrateGeneration.js"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { PgClaimStore, type ReserveParams } from "../src/stores/PgClaimStore.js"
import { IdentityHasher } from "../src/stores/identityHash.js"

const migrationCount = () =>
  readdirSync(fileURLToPath(new URL("../src/db/migrations/", import.meta.url))).filter((name) =>
    name.endsWith(".sql"),
  ).length

const schema = "account_fresh_test"
let admin: pg.Pool
let legacyStore: PgClaimStore
const legacyClaim: ReserveParams = {
  keyId: "test:legacy-generation",
  nameHash: `0x${"11".repeat(32)}`,
  userAddress: `0x${"aa".repeat(20)}`,
  freshNonce: 42n,
  nowSeconds: Math.floor(Date.now() / 1000),
  validityWindowSeconds: 3600,
  leaseSeconds: 120,
  maxAttempts: 5,
}
beforeAll(async () => {
  admin = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  legacyStore = new PgClaimStore(admin, new IdentityHasher("generation-test-pepper"))
  expect((await legacyStore.reserve(legacyClaim)).kind).toBe("reserved")
  await admin.query(
    "CREATE TABLE public.generation_preservation_probe (id integer PRIMARY KEY, value text)",
  )
  await admin.query("INSERT INTO public.generation_preservation_probe VALUES (1, 'old account')")
})
afterAll(async () => {
  delete process.env.ACCOUNT_DATABASE_SCHEMA
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await admin.query("DROP TABLE public.generation_preservation_probe")
  delete process.env.ACCOUNT_API_IMAGE
  await admin.end()
})

it("runs concurrent fresh migrations without modifying the old schema", async () => {
  process.env.ACCOUNT_DATABASE_SCHEMA = schema
  const first = createPool()
  const second = createPool()
  try {
    await Promise.all([migrateGeneration(first, schema), migrateGeneration(second, schema)])
    const history = await first.query("SELECT name FROM schema_migrations ORDER BY name")
    // One row per migration, not two: the concurrent pass must not re-apply any. Counted from the
    // directory `migrateGeneration` itself reads, so adding a migration never fails this.
    expect(history.rows).toHaveLength(migrationCount())
    expect((await first.query("SELECT current_schema() AS schema")).rows[0].schema).toBe(schema)
    expect(
      (await first.query("SELECT to_regclass('generation_preservation_probe') AS table_name"))
        .rows[0].table_name,
    ).toBeNull()
    expect((await admin.query("SELECT * FROM public.generation_preservation_probe")).rows).toEqual([
      { id: 1, value: "old account" },
    ])
    await first.query(
      "CREATE TABLE generation_preservation_probe (id integer PRIMARY KEY, value text)",
    )
    await first.query("INSERT INTO generation_preservation_probe VALUES (1, 'fresh account')")
    await migrateGeneration(second, schema)
    const deadline = BigInt(legacyClaim.nowSeconds + legacyClaim.validityWindowSeconds)
    const signature = `0x${"cc".repeat(65)}` as const
    expect(
      await legacyStore.finalize(
        legacyClaim.keyId,
        legacyClaim.nameHash,
        legacyClaim.freshNonce,
        deadline,
        signature,
      ),
    ).toEqual({ kind: "finalized" })
    expect(await legacyStore.reserve({ ...legacyClaim, freshNonce: 99n })).toEqual({
      kind: "issued",
      nonce: 42n,
      deadline,
      signature,
    })
    expect((await first.query("SELECT count(*) AS count FROM domain_claims")).rows[0].count).toBe(
      "0",
    )
  } finally {
    await first.end()
    await second.end()
  }
})

it("keeps both pools and new connections in the fresh schema", async () => {
  process.env.ACCOUNT_DATABASE_SCHEMA = schema
  for (const pool of [createPool(), createLimiterPool(), createPool()]) {
    try {
      expect((await pool.query("SELECT * FROM generation_preservation_probe")).rows).toEqual([
        { id: 1, value: "fresh account" },
      ])
    } finally {
      await pool.end()
    }
  }
  delete process.env.ACCOUNT_DATABASE_SCHEMA
  const legacy = createPool()
  try {
    expect((await legacy.query("SELECT * FROM generation_preservation_probe")).rows).toEqual([
      { id: 1, value: "old account" },
    ])
  } finally {
    await legacy.end()
  }
})

it("scopes catalog checks to the table that the migration changes", async () => {
  const client = await admin.connect()
  await client.query("BEGIN")
  try {
    await client.query("CREATE TABLE public.x_sessions (id integer, bound_name bytea)")
    await client.query(`CREATE TABLE ${schema}.x_sessions (id integer)`)
    await client.query(`SET LOCAL search_path TO ${schema}`)
    await client.query(
      readFileSync(
        new URL("../src/db/migrations/010_x_session_bound_name.sql", import.meta.url),
        "utf8",
      ),
    )
    const columns = await client.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'x_sessions'",
      [schema],
    )
    expect(columns.rows).toContainEqual({ column_name: "bound_name" })
  } finally {
    await client.query("ROLLBACK")
    client.release()
  }
})

it("refuses an unsafe schema before opening a pool", () => {
  process.env.ACCOUNT_DATABASE_SCHEMA = "public,account_fresh_test"
  expect(() => createPool()).toThrow("generation schema")
  expect(() => createLimiterPool()).toThrow("generation schema")
  delete process.env.ACCOUNT_DATABASE_SCHEMA
})

it("refuses connection URL options that override the generation schema", () => {
  const previous = process.env.DATABASE_URL
  const url = new URL(previous!)
  url.searchParams.set("options", "-c search_path=public")
  process.env.DATABASE_URL = url.href
  process.env.ACCOUNT_DATABASE_SCHEMA = schema
  try {
    expect(() => createPool()).toThrow("DATABASE_URL options")
    expect(() => createLimiterPool()).toThrow("DATABASE_URL options")
  } finally {
    process.env.DATABASE_URL = previous
    delete process.env.ACCOUNT_DATABASE_SCHEMA
  }
})

it("refuses a changed migration checksum without changing legacy rows", async () => {
  process.env.ACCOUNT_DATABASE_SCHEMA = schema
  const pool = createPool()
  const name = "019_name_grants.sql"
  const original = (
    await pool.query("SELECT sha256 FROM schema_migrations WHERE name = $1", [name])
  ).rows[0].sha256
  try {
    await pool.query("UPDATE schema_migrations SET sha256 = 'changed' WHERE name = $1", [name])
    await expect(migrateGeneration(pool, schema)).rejects.toThrow("changed after application")
    expect((await admin.query("SELECT * FROM public.generation_preservation_probe")).rows).toEqual([
      { id: 1, value: "old account" },
    ])
  } finally {
    await pool.query("UPDATE schema_migrations SET sha256 = $1 WHERE name = $2", [original, name])
    await pool.end()
    delete process.env.ACCOUNT_DATABASE_SCHEMA
  }
})

it("rolls back a migration and its journal entry, then retries", async () => {
  process.env.ACCOUNT_DATABASE_SCHEMA = schema
  const pool = createPool()
  try {
    await pool.query("DELETE FROM schema_migrations WHERE name = '019_name_grants.sql'")
    await pool.query("DROP TABLE name_grants")
    await pool.query(
      "ALTER TABLE schema_migrations ADD CONSTRAINT fail_last_migration CHECK (name <> '019_name_grants.sql')",
    )
    await expect(migrateGeneration(pool, schema)).rejects.toThrow("fail_last_migration")
    expect(
      (await pool.query("SELECT to_regclass('name_grants') AS table_name")).rows[0].table_name,
    ).toBeNull()
    expect(
      (await pool.query("SELECT name FROM schema_migrations WHERE name = '019_name_grants.sql'"))
        .rows,
    ).toEqual([])
    await pool.query("ALTER TABLE schema_migrations DROP CONSTRAINT fail_last_migration")
    await migrateGeneration(pool, schema)
    expect(
      (await pool.query("SELECT to_regclass('name_grants') AS table_name")).rows[0].table_name,
    ).toBe("name_grants")
    expect(
      (await pool.query("SELECT name FROM schema_migrations WHERE name = '019_name_grants.sql'"))
        .rows,
    ).toHaveLength(1)
  } finally {
    await pool.end()
    delete process.env.ACCOUNT_DATABASE_SCHEMA
  }
})

it("serves verified boot identity only after the application pools select the generation", async () => {
  process.env.ACCOUNT_DATABASE_SCHEMA = schema
  const provenance: ProfileProvenance = {
    ensDomain: "fresh.eth",
    profileId: "fresh",
    profileSha256: "a".repeat(64),
    versionId: "0.0.3",
    network: "testnet",
    profileUrl: "https://example.test/fresh.json",
    manifestUrl: "https://example.test/manifest.json",
    manifestGitSha: "b".repeat(40),
    registrationControllerSource: "manifest",
  }
  const config = domainOnlyConfig({ enabledServices: [], freeze: true })
  await expect(createApp(config)).rejects.toThrow("verified profile")
  process.env.ACCOUNT_API_IMAGE = `482881544723.dkr.ecr.eu-west-2.amazonaws.com/backend@sha256:${"c".repeat(
    64,
  )}`
  const migrationPool = createPool()
  try {
    await migrateGeneration(migrationPool, schema, {
      image: process.env.ACCOUNT_API_IMAGE,
      profileSha256: provenance.profileSha256!,
      versionId: provenance.versionId,
      ensDomain: provenance.ensDomain!,
      seed: async () => {},
    })
  } finally {
    await migrationPool.end()
  }
  const { app, shutdown } = await createApp(config, provenance)
  try {
    await withServer(app, async (base) => {
      const health = await (await fetch(`${base}/health`)).json()
      expect(health.deployment).toEqual({
        image: process.env.ACCOUNT_API_IMAGE,
        ensDomain: provenance.ensDomain,
        profileId: provenance.profileId,
        profileSha256: provenance.profileSha256,
        versionId: provenance.versionId,
        schema,
        registry: config.registry,
        registrationController: config.registrationController,
        accountFactory: config.accountFactory,
        chainId: config.chainId.toString(),
      })
      const failed = createPool()
      try {
        await expect(
          migrateGeneration(failed, schema, {
            image: process.env.ACCOUNT_API_IMAGE!,
            profileSha256: provenance.profileSha256!,
            versionId: provenance.versionId,
            ensDomain: provenance.ensDomain!,
            seed: async () => {
              throw new Error("seed failed after boot")
            },
          }),
        ).rejects.toThrow("seed failed")
        expect((await fetch(`${base}/health`)).status).toBe(503)
      } finally {
        await failed.end()
      }
    })
  } finally {
    await shutdown()
    delete process.env.ACCOUNT_DATABASE_SCHEMA
  }
  process.env.ACCOUNT_DATABASE_SCHEMA = "account_absent"
  try {
    await expect(createApp(config, provenance)).rejects.toThrow("schema is absent or differs")
  } finally {
    delete process.env.ACCOUNT_DATABASE_SCHEMA
  }
})

it("requires completed migrations and seed for the exact image and profile", async () => {
  process.env.ACCOUNT_DATABASE_SCHEMA = schema
  const pool = createPool()
  const image = `482881544723.dkr.ecr.eu-west-2.amazonaws.com/backend@sha256:${"d".repeat(64)}`
  const profileSha256 = "e".repeat(64)
  const seed = async () => {
    await pool.query(
      "INSERT INTO generation_preservation_probe VALUES (2, 'seeded') ON CONFLICT DO NOTHING",
    )
  }
  try {
    await expect(
      assertGenerationReady(pool, image, profileSha256, "0.12.0", "fresh.eth"),
    ).rejects.toThrow()
    await expect(
      migrateGeneration(pool, schema, {
        image,
        profileSha256,
        versionId: "0.12.0",
        ensDomain: "fresh.eth",
        seed: async () => {
          throw new Error("seed failed")
        },
      }),
    ).rejects.toThrow("seed failed")
    await expect(
      assertGenerationReady(pool, image, profileSha256, "0.12.0", "fresh.eth"),
    ).rejects.toThrow("have not completed")
    await migrateGeneration(pool, schema, {
      image,
      profileSha256,
      versionId: "0.12.0",
      ensDomain: "fresh.eth",
      seed,
    })
    await expect(
      assertGenerationReady(pool, image, profileSha256, "0.12.0", "fresh.eth"),
    ).resolves.toBeUndefined()
    expect(
      (await pool.query("SELECT value FROM generation_preservation_probe WHERE id = 2")).rows[0]
        .value,
    ).toBe("seeded")
    await expect(
      assertGenerationReady(pool, image, "f".repeat(64), "0.12.0", "fresh.eth"),
    ).rejects.toThrow("have not completed")
    await expect(
      assertGenerationReady(
        pool,
        image.replace("d".repeat(64), "f".repeat(64)),
        profileSha256,
        "0.12.0",
        "fresh.eth",
      ),
    ).rejects.toThrow("have not completed")
    await migrateGeneration(pool, schema, {
      image,
      profileSha256,
      versionId: "0.12.0",
      ensDomain: "fresh.eth",
      seed,
    })
    expect((await pool.query("SELECT * FROM generation_readiness")).rows).toHaveLength(1)
    await expect(
      assertGenerationReady(pool, image, profileSha256, "0.13.0", "fresh.eth"),
    ).rejects.toThrow("have not completed")
    await expect(
      assertGenerationReady(pool, image, profileSha256, "0.12.0", "other.eth"),
    ).rejects.toThrow("have not completed")
  } finally {
    await pool.end()
    delete process.env.ACCOUNT_DATABASE_SCHEMA
  }
})
