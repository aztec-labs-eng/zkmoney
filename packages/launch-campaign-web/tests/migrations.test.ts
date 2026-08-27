import { DatabaseSync } from "node:sqlite"
import { getMigrations } from "better-auth/db/migration"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { REWARD_ACTION_TYPES } from "../lib/rewards/constants"
import { authSchemaOptions, createCampaignSiwePlugin } from "../src/api/auth"
import { dbGet, type Db } from "../src/api/db"
import { dropAllTables, migrate } from "../src/api/migrate"

const ALL_MIGRATIONS = [
  "0001_init.sql",
  "0002_contact_email.sql",
  "0003_eligibility_claims.sql",
  "0004_user_eligibility_flags.sql",
  "0005_reward_actions.sql",
  "0006_invite_links.sql",
  "0007_invite_counts.sql",
  "0008_push.sql",
  "0009_push_receipts.sql",
  "0010_user_points.sql",
  "0011_wallet_address.sql",
  "0012_drop_x_profile_fields.sql",
]

// Asserts the checked-in SQL files fully produce the schema better-auth
// expects (core tables plus our additional fields, snake_case mappings,
// and the siwe plugin's walletAddress table included), by re-running its
// own migration planner over the migrated DB.
async function expectSchemaComplete(database: pg.Pool | DatabaseSync) {
  const { toBeCreated, toBeAdded } = await getMigrations({
    database,
    ...authSchemaOptions,
    telemetry: { enabled: false },
    plugins: [createCampaignSiwePlugin("http://localhost:3000")],
  })
  expect(toBeCreated).toHaveLength(0)
  expect(toBeAdded).toHaveLength(0)
}

// Every table the app owns beyond better-auth's; querying one that a migration failed to create
// throws, so a fresh-start run through ALL_MIGRATIONS is checked table by table.
const APP_TABLES = [
  "eligibility_claim",
  "reward_action_type",
  "reward_action",
  "invite_link",
  "invite_link_visit",
  "invite_referral",
  "push_subscription",
  "push_notification",
]

async function expectAppSchema(db: Db) {
  for (const table of APP_TABLES) {
    const row = await dbGet<{ n: number | string }>(db, `select count(*) as "n" from "${table}"`)
    expect(row, table).not.toBeNull()
  }
  // The reward catalogue seed landed, matching the constants the code awards against.
  const seeded = await dbGet<{ n: number | string }>(
    db,
    `select count(*) as "n" from "reward_action_type"`,
  )
  expect(Number(seeded!.n)).toBe(REWARD_ACTION_TYPES.length)
}

describe("sqlite migrations", () => {
  it("runs every migration from a fresh database and is idempotent", async () => {
    const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    const ran = await migrate(db)
    expect(ran).toEqual(ALL_MIGRATIONS)
    await expectSchemaComplete(db.database)
    await expectAppSchema(db)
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

// Postgres variant needs a live disposable database (CI provides one via the
// ci-launch-campaign.yml service container, so a broken Postgres migration
// fails CI); locally opt in with e.g.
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

  it("runs every migration from a fresh database and is idempotent", async () => {
    const db: Db = { kind: "postgres", pool: pool! }
    const ran = await migrate(db)
    expect(ran).toEqual(ALL_MIGRATIONS)
    await expectSchemaComplete(pool!)
    await expectAppSchema(db)
    expect(await migrate(db)).toEqual([])
  })
})
