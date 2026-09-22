import { DatabaseSync } from "node:sqlite"
import { getMigrations } from "better-auth/db/migration"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { REWARD_ACTION_TYPES } from "../lib/rewards/constants"
import { grantAccess, listQueue } from "../src/api/access"
import { authSchemaOptions, createCampaignSiwePlugin } from "../src/api/auth"
import { dbAll, dbGet, dbRun, type Db } from "../src/api/db"
import { confirmReferral } from "../src/api/invites"
import { dropAllTables, listMigrations, migrate } from "../src/api/migrate"
import { admissionState, awardReward } from "../src/api/rewards"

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
  "0011_access_grants.sql",
  "0012_wallet_address.sql",
  "0013_drop_x_profile_fields.sql",
  "0014_spec_reward_weights.sql",
  "0015_signup_source.sql",
  "0016_facts_forwarder.sql",
  "0017_rate_limit.sql",
  "0018_entitlement_sync.sql",
  "0019_reservation_credit.sql",
  "0020_reminder_emails.sql",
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
  "rate_limit_counters",
  "reminder_email",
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
  // Columns the app reads off better-auth's user table; naming a missing one throws.
  await dbAll(
    db,
    `select "points", "access_granted_at", "reminder_opted_in_at", "tag_claimed_at" from "user" limit 1`,
  )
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

  // Inviters credited under the sign-in rule keep the progress their friends' names represent, and
  // no more: the tally drops a friend who never reserved and counts them once when they do.
  it("0019 stamps referrals whose invited user holds a name, and re-bases tallies, rewards and points on them", async () => {
    const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    const files = listMigrations("sqlite")
    await migrate(
      db,
      files.filter((f) => f.name < "0019"),
    )
    const at = "2026-09-01T00:00:00.000Z"
    for (const [id, handle] of [
      ["inviter", "host"],
      ["named", "friend"],
      ["nameless", null],
    ] as const) {
      await dbRun(
        db,
        `insert into "user" ("id", "name", "sign_in_identifier", "handle", "email_verified", "created_at", "updated_at")
         values (?, ?, ?, ?, 0, ?, ?)`,
        [id, id, `${id}@x.invalid`, handle, at, at],
      )
    }
    await dbRun(
      db,
      `insert into "invite_link" ("id", "code", "user_id", "source_type", "created_at")
       values ('l1', 'bcdfghk', 'inviter', 'general-invite', ?)`,
      [at],
    )
    for (const invited of ["named", "nameless"]) {
      await dbRun(
        db,
        `insert into "invite_referral" ("id", "invite_link_id", "inviter_user_id", "invited_user_id", "created_at")
         values (?, 'l1', 'inviter', ?, ?)`,
        [`r-${invited}`, invited, at],
      )
      // The sign-in rule counted and rewarded both at sign-up.
      await dbRun(
        db,
        `update "user" set "invite_count_general" = "invite_count_general" + 1 where "id" = 'inviter'`,
      )
      await awardReward(db, { userId: "inviter", typeId: "invite-signup", invitedUserId: invited })
    }
    expect(await migrate(db, files)).toContain("0019_reservation_credit.sql")
    const referrals = () =>
      dbAll<{ invited: string; reservedAt: string | null }>(
        db,
        `select "invited_user_id" as "invited", "reserved_at" as "reservedAt" from "invite_referral" order by "invited_user_id"`,
      )
    const inviter = () =>
      dbGet<{ tally: number; rewards: number; points: number }>(
        db,
        `select "invite_count_general" as "tally", "points",
                (select count(*) from "reward_action" where "user_id" = 'inviter') as "rewards"
         from "user" where "id" = 'inviter'`,
      )
    const invitePoints = REWARD_ACTION_TYPES.find((t) => t.id === "invite-signup")!.points
    expect(await referrals()).toEqual([
      { invited: "named", reservedAt: at },
      { invited: "nameless", reservedAt: null },
    ])
    // The nameless friend's sign-in credit is withdrawn from the tally, the rewards and the points.
    expect(await inviter()).toEqual({ tally: 1, rewards: 1, points: invitePoints })

    expect(await confirmReferral(db, "nameless", "latecomer")).toBe("inviter")
    expect((await referrals())[1]).toEqual({ invited: "nameless", reservedAt: expect.any(String) })
    expect(await inviter()).toEqual({ tally: 2, rewards: 2, points: 2 * invitePoints })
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

  // node-postgres returns row_number() bigints as strings; SQLite cannot catch a missing Number().
  it("admissionState ranks, excludes a granted user, and answers numbers", async () => {
    const db: Db = { kind: "postgres", pool: pool! }
    await migrate(db)
    const insertUser = (id: string, createdAt: string) =>
      dbRun(
        db,
        `insert into "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at")
         values (?, ?, ?, false, ?, ?)`,
        [id, id, `${id}@x.invalid`, createdAt, createdAt],
      )
    await insertUser("pg-1", "2099-01-01T00:00:00.000Z")
    await insertUser("pg-2", "2099-01-02T00:00:00.000Z")
    await insertUser("pg-3", "2099-01-03T00:00:00.000Z")
    await dbRun(db, `update "user" set "access_granted_at" = ? where "id" = ?`, [
      "2099-06-01T00:00:00.000Z",
      "pg-2",
    ])

    expect(await admissionState(db, "pg-1")).toEqual({ status: "queued", queuePosition: 1 })
    expect(await admissionState(db, "pg-2")).toEqual({ status: "granted", queuePosition: null })
    expect(await admissionState(db, "pg-3")).toEqual({ status: "queued", queuePosition: 2 })
    expect(await admissionState(db, "nobody")).toBeNull()
  })

  it("listQueue and grantAccess answer numbers and ISO dates", async () => {
    const db: Db = { kind: "postgres", pool: pool! }
    const insertUser = (id: string, handle: string, createdAt: string) =>
      dbRun(
        db,
        `insert into "user" ("id", "name", "sign_in_identifier", "handle", "email_verified", "created_at", "updated_at")
         values (?, ?, ?, ?, false, ?, ?)`,
        [id, id, `${id}@x.invalid`, handle, createdAt, createdAt],
      )
    await insertUser("pg-alice", "alice", "2099-01-04T00:00:00.000Z")
    await insertUser("pg-bob", "bob", "2099-01-05T00:00:00.000Z")

    expect(await grantAccess(db, { next: 1 }, { apply: true })).toEqual({
      applied: true,
      granted: [{ id: "pg-1", handle: null }],
      alreadyGranted: [],
    })
    expect(await grantAccess(db, { handles: ["@Alice"] }, { apply: true })).toEqual({
      applied: true,
      granted: [{ id: "pg-alice", handle: "alice" }],
      alreadyGranted: [],
    })
    expect(await grantAccess(db, { handles: ["alice", "bob"] }, { apply: false })).toEqual({
      applied: false,
      granted: [{ id: "pg-bob", handle: "bob" }],
      alreadyGranted: [{ id: "pg-alice", handle: "alice" }],
    })
    expect(await listQueue(db, 1)).toEqual({
      total: 2,
      page: 1,
      pageSize: 50,
      entries: [
        { position: 1, handle: null, points: 0, signedUpAt: "2099-01-03T00:00:00.000Z" },
        { position: 2, handle: "bob", points: 0, signedUpAt: "2099-01-05T00:00:00.000Z" },
      ],
    })
  })
})
