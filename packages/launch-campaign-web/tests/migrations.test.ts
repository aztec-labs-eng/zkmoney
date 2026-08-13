import { DatabaseSync } from "node:sqlite"
import { getMigrations } from "better-auth/db/migration"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { authSchemaOptions } from "../server/auth"
import type { Db } from "../server/db"
import { migrate } from "../server/migrate"

const ALL_MIGRATIONS = [
  "0001_init.sql",
  "0002_contact_email.sql",
  "0003_eligibility_claims.sql",
  "0004_user_eligibility_flags.sql",
  "0005_reward_actions.sql",
  "0006_invite_links.sql",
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
})

// Postgres variant needs a live disposable database; opt in with e.g.
//   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres pnpm test
const pgUrl = process.env.TEST_DATABASE_URL
describe.skipIf(!pgUrl)("postgres migrations", () => {
  const pool = pgUrl ? new pg.Pool({ connectionString: pgUrl }) : undefined

  async function dropAll() {
    for (const table of [
      "invite_link_visit",
      "invite_referral",
      "invite_link",
      "reward_action",
      "reward_action_type",
      "eligibility_claim",
      "verification",
      "account",
      "session",
      "user",
      "schema_migrations",
    ]) {
      await pool!.query(`DROP TABLE IF EXISTS "${table}" CASCADE`)
    }
  }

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
