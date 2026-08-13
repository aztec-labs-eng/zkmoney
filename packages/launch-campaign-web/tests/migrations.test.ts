import { DatabaseSync } from "node:sqlite"
import { getMigrations } from "better-auth/db/migration"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { authSchemaOptions } from "../server/auth"
import type { Db } from "../server/db"
import { dropAllTables, migrate } from "../server/migrate"

const ALL_MIGRATIONS = [
  "0001_init.sql",
  "0002_contact_email.sql",
  "0003_eligibility_claims.sql",
  "0004_user_eligibility_flags.sql",
  "0005_reward_actions.sql",
  "0006_invite_links.sql",
  "0007_invite_counts.sql",
  "0008_push.sql",
]

// Asserts the checked-in SQL files fully produce the schema better-auth
// expects (core tables plus our additional fields, snake_case mappings
// included), by re-running its own migration planner over the migrated DB.
async function expectSchemaComplete(database: pg.Pool | DatabaseSync) {
  const { toBeCreated, toBeAdded } = await getMigrations({
    database,
    ...authSchemaOptions,
    telemetry: { enabled: false },
  })
  expect(toBeCreated).toHaveLength(0)
  expect(toBeAdded).toHaveLength(0)
}

describe("sqlite migrations", () => {
  it("creates the full better-auth schema and is idempotent", async () => {
    const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    const ran = await migrate(db)
    expect(ran).toEqual(ALL_MIGRATIONS)
    await expectSchemaComplete(db.database)
    expect(await migrate(db)).toEqual([])
  })

  it("dropAllTables tears everything down for a from-scratch migrate (db:reset)", async () => {
    const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    await migrate(db)
    db.database
      .prepare(
        `INSERT INTO "verification" ("id", "identifier", "value", "expires_at", "created_at", "updated_at")
         VALUES ('v1', 'i', 'v', datetime('now'), datetime('now'), datetime('now'))`,
      )
      .run()

    const dropped = await dropAllTables(db)
    expect(dropped).toEqual(expect.arrayContaining(["user", "verification", "schema_migrations"]))
    const remaining = db.database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
    expect(remaining).toEqual([])

    // A fresh migrate applies everything again, none of it recorded as already run.
    expect(await migrate(db)).toEqual(ALL_MIGRATIONS)
    await expectSchemaComplete(db.database)
  })
})

// Postgres variant needs a live disposable database; opt in with e.g.
//   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres pnpm test
const pgUrl = process.env.TEST_DATABASE_URL
describe.skipIf(!pgUrl)("postgres migrations", () => {
  const pool = pgUrl ? new pg.Pool({ connectionString: pgUrl }) : undefined

  // The db:reset teardown doubles as the test's cleanup, covering it on Postgres too.
  const dropAll = () => dropAllTables({ kind: "postgres", pool: pool! })

  beforeAll(dropAll)

  afterAll(async () => {
    if (!pool) return
    await dropAll()
    await pool.end()
  })

  it("creates the full better-auth schema and is idempotent", async () => {
    const db: Db = { kind: "postgres", pool: pool! }
    const ran = await migrate(db)
    expect(ran).toEqual(ALL_MIGRATIONS)
    await expectSchemaComplete(pool!)
    expect(await migrate(db)).toEqual([])
  })
})
