import { DatabaseSync } from "node:sqlite"
import { getMigrations } from "better-auth/db/migration"
import pg from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { FRIENDS_FOR_FREE_TAG, REWARD_ACTION_TYPES } from "../lib/rewards/constants"
import { grantAccess, listQueue } from "../src/api/access"
import { authSchemaOptions, createCampaignSiwePlugin } from "../src/api/auth"
import { dbAll, dbGet, dbRun, type Db } from "../src/api/db"
import { confirmReferral } from "../src/api/invites"
import { dropAllTables, listMigrations, migrate, type MigrationFile } from "../src/api/migrate"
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
  "0020_tag_earned.sql",
  "0021_facts_identity.sql",
  "0022_unique_user_handle.sql",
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
  "posthog_facts_binding",
]

async function expectAppSchema(db: Db) {
  for (const table of APP_TABLES) {
    const row = await dbGet<{ n: number | string }>(db, `select count(*) as "n" from "${table}"`)
    expect(row, table).not.toBeNull()
  }
  const factsTables = await dbAll<{ name: string }>(
    db,
    db.kind === "sqlite"
      ? `select name from sqlite_master where type = 'table' and name like 'posthog_facts_%'`
      : `select table_name as name from information_schema.tables
         where table_schema = 'public' and table_name like 'posthog_facts_%'`,
  )
  expect(factsTables.map((row) => row.name).sort()).toEqual([
    "posthog_facts_binding",
    "posthog_facts_cursor",
  ])
  // The reward catalogue seed landed, matching the constants the code awards against.
  const seeded = await dbGet<{ n: number | string }>(
    db,
    `select count(*) as "n" from "reward_action_type"`,
  )
  expect(Number(seeded!.n)).toBe(REWARD_ACTION_TYPES.length)
  // Columns the app reads off better-auth's user table; naming a missing one throws.
  await dbAll(
    db,
    `select "points", "access_granted_at", "tag_earned_at", "reminder_opted_in_at", "tag_claimed_at" from "user" limit 1`,
  )
}

/**
 * 0020 stamps tags earned before it: the earlier of a past-user claim and the first credited
 * referral, a claim winning a tie. An aztec-sale claim or a referral whose friend never reserved
 * earns nothing.
 */
async function expectTagEarnedBackfill(db: Db, files: MigrationFile[]) {
  await migrate(
    db,
    files.filter((f) => f.name < "0020"),
  )
  const at = (day: string) => `2026-09-${day}T08:00:00.000Z`
  const users = ["claimer", "referrer", "claimFirst", "referralFirst", "tie", "saleOnly", "pending"]
  const friends = ["f1", "f2", "f3", "f4", "f5", "f6"]
  for (const id of [...users, ...friends]) {
    await dbRun(
      db,
      `insert into "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at")
       values (?, ?, ?, false, ?, ?)`,
      [id, id, `${id}@x.invalid`, at("01"), at("01")],
    )
  }
  const claim = (user: string, category: number, day: string) =>
    dbRun(
      db,
      `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
       values (?, ?, ?, ?, 'r', 'p', ?)`,
      [`c-${user}`, user, category, `n-${user}`, at(day)],
    )
  await claim("claimer", 1, "02")
  await claim("claimFirst", 1, "03")
  await claim("referralFirst", 1, "06")
  await claim("tie", 1, "07")
  await claim("saleOnly", 2, "04")
  const refer = async (inviter: string, friend: string, day: string | null) => {
    await dbRun(
      db,
      `insert into "invite_link" ("id", "code", "user_id", "source_type", "created_at")
       values (?, ?, ?, 'general-invite', ?) on conflict do nothing`,
      [`l-${inviter}`, `code${inviter}`, inviter, at("01")],
    )
    await dbRun(
      db,
      `insert into "invite_referral" ("id", "invite_link_id", "inviter_user_id", "invited_user_id", "created_at", "reserved_at")
       values (?, ?, ?, ?, ?, ?)`,
      [`r-${friend}`, `l-${inviter}`, inviter, friend, at("01"), day === null ? null : at(day)],
    )
  }
  await refer("referrer", "f1", "05")
  await refer("referrer", "f2", "04")
  await refer("claimFirst", "f3", "08")
  await refer("referralFirst", "f4", "05")
  await refer("tie", "f5", "07")
  await refer("pending", "f6", null)

  expect(await migrate(db, files)).toEqual([
    "0020_reminder_emails.sql",
    "0020_tag_earned.sql",
    "0021_facts_identity.sql",
    "0022_unique_user_handle.sql",
  ])
  const rows = await dbAll<{ id: string; at: unknown; camp: string | null }>(
    db,
    `select "id", "tag_earned_at" as "at", "tag_earned_camp" as "camp" from "user"
     where "tag_earned_at" is not null or "tag_earned_camp" is not null`,
  )
  // Sorted here: SQL ordering of text follows the database collation, which differs between hosts.
  rows.sort((a, b) => (a.id < b.id ? -1 : 1))
  expect(rows.map((r) => ({ ...r, at: new Date(r.at as string | Date).toISOString() }))).toEqual([
    { id: "claimFirst", at: at("03"), camp: "zkmoney" },
    { id: "claimer", at: at("02"), camp: "zkmoney" },
    { id: "referralFirst", at: at("05"), camp: "invites" },
    { id: "referrer", at: at("04"), camp: "invites" },
    { id: "tie", at: at("07"), camp: "zkmoney" },
  ])
}

/**
 * The two 0020s come from separate lines of work: a database that ran every migration but the
 * named ones picks up exactly those, whatever their filename order, and lands on the full schema.
 */
async function expectUpgradeRuns(db: Db, files: MigrationFile[], pending: string[]) {
  await migrate(
    db,
    files.filter((f) => !pending.includes(f.name)),
  )
  expect(await migrate(db, files)).toEqual(pending)
  await expectSchemaComplete(db.kind === "sqlite" ? db.database : db.pool)
  await expectAppSchema(db)
  expect(await migrate(db, files)).toEqual([])
}

const UPGRADES = [
  ["next", ["0020_reminder_emails.sql"]],
  ["the reminder emails", ["0020_tag_earned.sql", "0021_facts_identity.sql"]],
] as const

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
    expect(
      await migrate(
        db,
        files.filter((f) => f.name < "0020"),
      ),
    ).toEqual(["0019_reservation_credit.sql"])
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

  it("0020 stamps the tags earned before it from claims and credited referrals", async () => {
    // The backfill takes a user's first credited referral as the earning one.
    expect(FRIENDS_FOR_FREE_TAG).toBe(1)
    const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    await expectTagEarnedBackfill(db, listMigrations("sqlite"))
  })

  it("0021 leaves existing forwarder cursors unadopted and allows one key binding", async () => {
    const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    const files = listMigrations("sqlite")
    await migrate(
      db,
      files.filter((f) => f.name < "0021"),
    )
    await dbRun(
      db,
      `insert into "posthog_facts_cursor" ("stream", "last_ts", "last_id") values ('signup', 't', 'u')`,
    )
    await migrate(db, files)
    expect(
      await dbAll(
        db,
        `select "stream", "last_ts", "floor_ts", "floor_id" from "posthog_facts_cursor"`,
      ),
    ).toEqual([{ stream: "signup", last_ts: "t", floor_ts: null, floor_id: null }])
    expect(await dbAll(db, `select * from "posthog_facts_binding"`)).toEqual([])
    await expect(
      dbRun(
        db,
        `insert into "posthog_facts_binding" ("id", "key_check", "bound_at")
         values (2, 'c', 't')`,
      ),
    ).rejects.toThrow()
  })

  it.each(UPGRADES)("upgrades a database migrated on %s", async (_, pending) => {
    const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    await expectUpgradeRuns(db, listMigrations("sqlite"), [...pending])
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

describe.skipIf(!pgUrl)("postgres handle reconciliation", () => {
  const pool = pgUrl ? new pg.Pool({ connectionString: pgUrl }) : undefined
  const dropAll = () => dropAllTables({ kind: "postgres", pool: pool! })
  const files = listMigrations("postgres")
  const db: Db = { kind: "postgres", pool: pool! }

  beforeEach(dropAll)
  afterAll(async () => {
    if (!pool) return
    await dropAll()
    await pool.end()
  })

  async function seedDuplicateUsers(spypsyExpiry: string) {
    await migrate(
      db,
      files.filter((f) => f.name < "0022"),
    )
    const rows = [
      ["pNEDmsJpW953UjZFpwvdLVa75G3E1q8p", "graham", null, null, null],
      ["Z4eJxcW44YKA6rcWkNFodprOgZV309Up", "graham", "2026-09-29", "2026-10-06", "2026-09-29"],
      ["1fRaM1WHbzmibmfXyUzKYTb3ZeIq84P6", "randyquaye", null, null, null],
      ["8q0LJohgoXbzhcFNXfV1V3Bp9hs2TnRX", "randyquaye", "2026-09-28", "2026-10-05", "2026-09-29"],
      ["0rtMZaqzS5K3rCOyMXaC7XE7ovE2dqzE", "spypsy", null, null, null],
      ["mSt1GCynFR2i9sscKhVNb8zQG31Em31U", "spypsy", "2026-09-29", spypsyExpiry, null],
    ]
    for (const [id, handle, reservedAt, endsAt, claimedAt] of rows) {
      await dbRun(
        db,
        `insert into "user" ("id", "name", "sign_in_identifier", "handle", "email_verified",
          "created_at", "updated_at", "reserved_at", "reservation_ends_at", "tag_claimed_at")
         values (?, ?, ?, ?, false, ?, ?, ?, ?, ?)`,
        [
          id,
          id,
          `${id}@x.invalid`,
          handle,
          "2026-09-01",
          "2026-09-01",
          reservedAt,
          endsAt,
          claimedAt,
        ],
      )
    }
  }

  it("clears only the three stale handles before adding the unique index", async () => {
    await seedDuplicateUsers("2099-01-01")
    expect(await migrate(db, files)).toEqual(["0022_unique_user_handle.sql"])
    const rows = await dbAll<{ id: string; handle: string | null }>(
      db,
      `select "id", "handle" from "user" order by "id"`,
    )
    expect(rows).toHaveLength(6)
    expect(
      rows
        .filter((row) => row.handle !== null)
        .map((row) => row.id)
        .sort(),
    ).toEqual([
      "8q0LJohgoXbzhcFNXfV1V3Bp9hs2TnRX",
      "Z4eJxcW44YKA6rcWkNFodprOgZV309Up",
      "mSt1GCynFR2i9sscKhVNb8zQG31Em31U",
    ])
    await expect(
      dbRun(db, `update "user" set "handle" = 'GRAHAM' where "id" = ?`, [
        "pNEDmsJpW953UjZFpwvdLVa75G3E1q8p",
      ]),
    ).rejects.toThrow()
  })

  it("fails without changing users when the reservation has expired", async () => {
    await seedDuplicateUsers("2026-09-30")
    await expect(migrate(db, files)).rejects.toThrow("ownership evidence changed")
    const rows = await dbAll<{ handle: string | null }>(
      db,
      `select "handle" from "user" where lower("handle") = 'spypsy'`,
    )
    expect(rows).toHaveLength(2)
  })
})

describe.skipIf(!pgUrl)("postgres tag-earned backfill", () => {
  const pool = pgUrl ? new pg.Pool({ connectionString: pgUrl }) : undefined
  const dropAll = () => dropAllTables({ kind: "postgres", pool: pool! })

  beforeAll(dropAll)

  afterAll(async () => {
    if (!pool) return
    await dropAll()
    await pool.end()
  })

  it("0020 stamps the tags earned before it from claims and credited referrals", async () => {
    await expectTagEarnedBackfill({ kind: "postgres", pool: pool! }, listMigrations("postgres"))
  })
})

describe.skipIf(!pgUrl)("postgres upgrades", () => {
  const pool = pgUrl ? new pg.Pool({ connectionString: pgUrl }) : undefined
  const dropAll = () => dropAllTables({ kind: "postgres", pool: pool! })

  beforeEach(dropAll)

  afterAll(async () => {
    if (!pool) return
    await dropAll()
    await pool.end()
  })

  it.each(UPGRADES)("upgrades a database migrated on %s", async (_, pending) => {
    const db: Db = { kind: "postgres", pool: pool! }
    await expectUpgradeRuns(db, listMigrations("postgres"), [...pending])
  })
})
