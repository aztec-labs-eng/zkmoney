import { DatabaseSync } from "node:sqlite"
import pg from "pg"
import { afterEach, describe, expect, it, vi } from "vitest"
import { dbAll, dbRun, type Db } from "../src/api/db"
import { migrate } from "../src/api/migrate"
import {
  FactsForwardError,
  SETTLE_MS,
  factUuid,
  forwardFacts,
  parseFactsArgs,
  runFactsForward,
} from "../src/api/factsForward"
import { createPosthogFactsSender, type FactEvent } from "../src/api/posthog"

/** RFC 9562 version 8 layout. */
const UUID_V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

afterEach(() => vi.unstubAllGlobals())

async function freshDb(): Promise<Db> {
  const db: Db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
  await migrate(db)
  return db
}

function captureSender() {
  const batches: FactEvent[][] = []
  return {
    batches,
    all: () => batches.flat(),
    sender: async (events: FactEvent[]) => {
      batches.push(events)
    },
  }
}

async function insertUser(
  db: Db,
  id: string,
  createdAt: string,
  extra: { source?: string; ref?: string; grantedAt?: string; lane?: string } = {},
) {
  await dbRun(
    db,
    `insert into "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at",
       "signup_source", "referred_by_invite_code", "access_granted_at", "access_granted_lane")
     values (?, ?, ?, false, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      id,
      `${id}@x.invalid`,
      createdAt,
      createdAt,
      extra.source ?? null,
      extra.ref ?? null,
      extra.grantedAt ?? null,
      extra.lane ?? null,
    ],
  )
}

describe("forwardFacts", () => {
  it("forwards all production facts with day-level timestamps and replays them on reset", async () => {
    const db = await freshDb()
    await insertUser(db, "older", "2020-01-01T11:59:59.000Z")
    await insertUser(db, "newer", "2026-09-07T12:00:00.000Z")
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true }))
    vi.stubGlobal("fetch", fetchFn)
    const sender = createPosthogFactsSender({
      CAMPAIGN_ENV: "prod",
      POSTHOG_PRODUCTION_API_KEY: "production",
    })!
    expect((await forwardFacts(db, sender, { dry: true })).sent.signup).toBe(2)
    expect(fetchFn).not.toHaveBeenCalled()
    expect((await forwardFacts(db, sender)).sent.signup).toBe(2)
    const body = JSON.parse(String(fetchFn.mock.calls[0][1].body))
    expect(body.api_key).toBe("production")
    expect(body.batch).toMatchObject([
      {
        event: "campaign_signup",
        uuid: expect.stringMatching(UUID_V8),
        timestamp: "2020-01-01T00:00:00.000Z",
        properties: { metrics_environment: "production" },
      },
      {
        event: "campaign_signup",
        uuid: expect.stringMatching(UUID_V8),
        timestamp: "2026-09-07T00:00:00.000Z",
        properties: { metrics_environment: "production" },
      },
    ])
    expect((await forwardFacts(db, sender)).sent.signup).toBe(0)
    expect((await forwardFacts(db, sender, { reset: true })).sent.signup).toBe(2)
  })

  it("maps every stream with day-truncated timestamps and closed props", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:15:00.000Z", { source: "email", ref: "abc123" })
    await insertUser(db, "u2", "2026-08-21T10:00:00.000Z", {
      source: "not-a-channel", // out of vocabulary → direct, never the raw string
      grantedAt: "2026-08-25T08:00:00.000Z",
      lane: "queue",
    })
    await dbRun(
      db,
      `insert into "reward_action" ("id", "user_id", "type_id", "created_at") values (?, ?, ?, ?)`,
      ["r1", "u1", "past-zkmoney-user", "2026-08-22T12:00:00.000Z"],
    )
    await dbRun(
      db,
      `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
       values (?, ?, 1, ?, ?, ?, ?)`,
      ["e1", "u1", "0x01", "0x02", "0x03", "2026-08-22T12:00:01.000Z"],
    )
    await dbRun(
      db,
      `insert into "eligibility_claim" ("id", "user_id", "category", "nullifier", "merkle_root", "proof", "created_at")
       values (?, ?, 2, ?, ?, ?, ?)`,
      ["e2", "u2", "0x04", "0x05", "0x06", "2026-08-22T13:00:00.000Z"],
    )
    await dbRun(
      db,
      `insert into "invite_link" ("id", "code", "user_id", "source_type", "created_at") values (?, ?, ?, ?, ?)`,
      ["l1", "abc123", "u1", "general-invite", "2026-08-20T09:20:00.000Z"],
    )
    await dbRun(
      db,
      `insert into "invite_link_visit" ("id", "invite_link_id", "visited_at") values (?, ?, ?)`,
      ["v1", "l1", "2026-08-23T07:00:00.000Z"],
    )
    await dbRun(
      db,
      `insert into "invite_referral" ("id", "invite_link_id", "inviter_user_id", "invited_user_id", "created_at", "reserved_at")
       values (?, ?, ?, ?, ?, ?)`,
      ["ref1", "l1", "u1", "u2", "2026-08-23T08:00:00.000Z", "2026-08-24T09:30:00.000Z"],
    )
    await dbRun(
      db,
      `insert into "push_notification" ("id", "user_id", "title", "status", "created_at", "delivered_at", "clicked_at")
       values (?, ?, ?, ?, ?, ?, ?)`,
      [
        "p1",
        "u1",
        "t",
        "sent",
        "2026-08-24T05:00:00.000Z",
        "2026-08-24T06:00:00.000Z",
        "2026-08-24T06:05:00.000Z",
      ],
    )

    await dbRun(
      db,
      `update "user" set "tag_earned_at" = ?, "tag_earned_camp" = 'zkmoney' where "id" = 'u1'`,
      ["2026-08-22T12:00:02.000Z"],
    )
    await dbRun(
      db,
      `update "user" set "tag_earned_at" = ?, "tag_earned_camp" = 'not-a-camp' where "id" = 'u2'`,
      ["2026-08-26T12:00:00.000Z"],
    )

    const cap = captureSender()
    const summary = await forwardFacts(db, cap.sender)
    expect(summary.sent).toEqual({
      signup: 2,
      access_granted: 1,
      tag_earned: 2,
      reward: 1,
      eligibility: 2,
      invite_visited: 1,
      invite_converted: 1,
      invite_reserved: 1,
      push_delivered: 1,
      push_clicked: 1,
    })

    const byEvent = Object.fromEntries(cap.all().map((e) => [`${e.event}:${e.timestamp}`, e]))
    expect(byEvent["campaign_signup:2026-08-20T00:00:00.000Z"].properties).toEqual({
      source: "email",
      referred: true,
    })
    expect(byEvent["campaign_signup:2026-08-21T00:00:00.000Z"].properties).toEqual({
      source: "direct",
      referred: false,
    })
    expect(byEvent["campaign_access_granted:2026-08-25T00:00:00.000Z"].properties).toEqual({
      lane: "queue",
    })
    expect(byEvent["campaign_tag_earned:2026-08-22T00:00:00.000Z"].properties).toEqual({
      camp: "zkmoney",
    })
    // An unknown camp is dropped, never forwarded raw.
    expect(byEvent["campaign_tag_earned:2026-08-26T00:00:00.000Z"].properties).toEqual({})
    expect(byEvent["campaign_reward_awarded:2026-08-22T00:00:00.000Z"].properties).toEqual({
      type: "past-zkmoney-user",
    })
    const claims = cap.all().filter((e) => e.event === "campaign_eligibility_claimed")
    expect(claims.map((e) => e.properties)).toEqual([
      { category: "past-zk-user", awarded: true },
      { category: "aztec-sale", awarded: false },
    ])
    expect(byEvent["campaign_invite_visited:2026-08-23T00:00:00.000Z"].properties).toEqual({})
    expect(byEvent["campaign_invite_converted:2026-08-23T00:00:00.000Z"].properties).toEqual({})
    expect(byEvent["campaign_invite_reserved:2026-08-24T00:00:00.000Z"].properties).toEqual({})
    expect(byEvent["campaign_push_clicked:2026-08-24T00:00:00.000Z"].properties).toEqual({})
    // Nothing identifying leaves: only the closed prop keys above ever appear.
    for (const e of cap.all()) {
      expect(
        Object.keys(e.properties).every((k) =>
          ["source", "referred", "lane", "camp", "type", "category", "awarded"].includes(k),
        ),
      ).toBe(true)
    }
  })

  it("is idempotent over re-runs and forwards only the delta afterwards", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:15:00.000Z")
    const cap = captureSender()
    await forwardFacts(db, cap.sender)
    expect(cap.all()).toHaveLength(1)

    const again = captureSender()
    expect((await forwardFacts(db, again.sender)).sent.signup).toBe(0)
    expect(again.all()).toHaveLength(0)

    await insertUser(db, "u2", "2026-08-21T09:15:00.000Z")
    const delta = captureSender()
    expect((await forwardFacts(db, delta.sender)).sent.signup).toBe(1)
  })

  it("--dry reports without advancing; --reset rebuilds the copy from scratch", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:15:00.000Z")
    const dry = captureSender()
    expect((await forwardFacts(db, dry.sender, { dry: true })).sent.signup).toBe(1)
    expect(dry.all()).toHaveLength(0)

    const first = captureSender()
    expect((await forwardFacts(db, first.sender)).sent.signup).toBe(1)
    const rebuilt = captureSender()
    expect((await forwardFacts(db, rebuilt.sender, { reset: true })).sent.signup).toBe(1)
  })

  it("respects the per-stream limit and resumes where it left off", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    await insertUser(db, "u2", "2026-08-20T10:00:00.000Z")
    await insertUser(db, "u3", "2026-08-20T11:00:00.000Z")
    const cap = captureSender()
    expect((await forwardFacts(db, cap.sender, { limit: 2 })).sent.signup).toBe(2)
    expect((await forwardFacts(db, cap.sender, { limit: 2 })).sent.signup).toBe(1)
    expect((await forwardFacts(db, cap.sender, { limit: 2 })).sent.signup).toBe(0)
  })

  it("gives each fact a keyed UUID that is stable across runs and resets and differs per stream", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
      grantedAt: "2026-08-21T09:00:00.000Z",
    })
    const first = captureSender()
    await forwardFacts(db, first.sender)
    const [signup, grant] = first.all()
    expect(signup.uuid).toMatch(UUID_V8)
    expect(grant.uuid).toMatch(UUID_V8)
    // One user row feeds two facts; nothing shared between them joins the two.
    expect(signup.uuid).not.toBe(grant.uuid)
    expect(JSON.stringify(first.all())).not.toContain("u1")

    const replay = captureSender()
    await forwardFacts(db, replay.sender, { reset: true })
    expect(replay.all()).toEqual(first.all())

    // The key is this database's own: another database derives other UUIDs for the same ids.
    const other = await freshDb()
    await insertUser(other, "u1", "2026-08-20T09:00:00.000Z")
    const elsewhere = captureSender()
    await forwardFacts(other, elsewhere.sender)
    expect(elsewhere.all()[0].uuid).not.toBe(signup.uuid)
    expect(await dbAll(db, `select "id" from "posthog_facts_key"`)).toEqual([{ id: 1 }])
  })

  it("derives UUIDs as an HMAC of stream and row id", () => {
    expect(factUuid("k", "signup", "u1")).toBe(factUuid("k", "signup", "u1"))
    expect(factUuid("k", "signup", "u1")).not.toBe(factUuid("k", "access_granted", "u1"))
    expect(factUuid("k", "signup", "u1")).not.toBe(factUuid("k2", "signup", "u1"))
    expect(factUuid("k", "signup", "u1")).toMatch(UUID_V8)
  })

  it("keeps an accepted stream's progress when a later stream fails, and resends only the failed one", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
      grantedAt: "2026-08-21T09:00:00.000Z",
    })
    const accepted: FactEvent[] = []
    const failing = async (events: FactEvent[]) => {
      if (events[0].event === "campaign_access_granted")
        throw new Error("posthog batch failed: 503")
      accepted.push(...events)
    }
    const error = await forwardFacts(db, failing).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(FactsForwardError)
    expect((error as FactsForwardError).summary).toMatchObject({
      failed: ["access_granted"],
      sent: { signup: 1, access_granted: 0 },
    })

    const retry = captureSender()
    const summary = await forwardFacts(db, retry.sender)
    expect(summary.sent).toMatchObject({ signup: 0, access_granted: 1 })
    expect(summary.failed).toEqual([])
    // One signup copy in total: the grant's failure did not roll the signup cursor back.
    expect([...accepted, ...retry.all()].filter((e) => e.event === "campaign_signup")).toHaveLength(
      1,
    )
  })

  it("tells an operator which streams failed, why, and what the others sent", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
      grantedAt: "2026-08-21T09:00:00.000Z",
    })
    const failing = async (events: FactEvent[]) => {
      if (events[0].event === "campaign_access_granted")
        throw new Error("posthog batch failed: 503")
    }
    const error = await runFactsForward(db, [], failing).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain(
      "facts forwarding failed for access_granted (posthog batch failed: 503)",
    )
    expect(message).toContain("signup: 1\n")
    expect(message).toContain("access_granted: 0 (failed)")
    expect((error as Error).cause).toBeInstanceOf(FactsForwardError)
  })

  it("resends a batch whose response was lost as the same events, which PostHog deduplicates", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    const delivered: FactEvent[] = []
    // PostHog stored the batch, but the response never came back.
    const lost = async (events: FactEvent[]) => {
      delivered.push(...events)
      throw new Error("posthog batch failed: timeout")
    }
    await expect(forwardFacts(db, lost)).rejects.toBeInstanceOf(FactsForwardError)
    const retry = captureSender()
    await forwardFacts(db, retry.sender)
    const key = (e: FactEvent) => `${e.uuid} ${e.event} ${e.timestamp}`
    expect(retry.all().map(key)).toEqual(
      delivered.filter((e) => e.event === "campaign_signup").map(key),
    )
  })

  it("holds rows stamped inside the settle window until a later run", async () => {
    const db = await freshDb()
    const stamped = Date.parse("2026-09-20T12:00:00.000Z")
    await insertUser(db, "u1", new Date(stamped).toISOString())
    const cap = captureSender()
    expect((await forwardFacts(db, cap.sender, { now: () => stamped + 1000 })).sent.signup).toBe(0)
    expect(
      (await forwardFacts(db, cap.sender, { now: () => stamped + SETTLE_MS })).sent.signup,
    ).toBe(1)
  })

  it("adopts a cursor written before event UUIDs as its floor, and a reset stops there", async () => {
    const db = await freshDb()
    await insertUser(db, "old", "2026-08-01T09:00:00.000Z")
    await insertUser(db, "new", "2026-08-10T09:00:00.000Z")
    // The UUID-less forwarder sent "old" and left this cursor.
    await dbRun(
      db,
      `insert into "posthog_facts_cursor" ("stream", "last_ts", "last_id") values ('signup', ?, 'old')`,
      ["2026-08-01T09:00:00.000Z"],
    )
    const first = captureSender()
    expect((await forwardFacts(db, first.sender)).sent.signup).toBe(1)
    expect(first.all().map((e) => e.timestamp)).toEqual(["2026-08-10T00:00:00.000Z"])

    const dry = captureSender()
    expect((await forwardFacts(db, dry.sender, { reset: true, dry: true })).sent.signup).toBe(1)
    const reset = captureSender()
    expect((await forwardFacts(db, reset.sender, { reset: true })).sent.signup).toBe(1)
    // Only the identified fact is sent again, as the same event; "old" is never duplicated.
    expect(reset.all()).toEqual(first.all())

    const everything = captureSender()
    const all = await forwardFacts(db, everything.sender, { reset: true, includeLegacy: true })
    expect(all.sent.signup).toBe(2)
    expect(
      await dbAll(
        db,
        `select "floor_ts", "floor_id" from "posthog_facts_cursor" where "stream" = 'signup'`,
      ),
    ).toEqual([{ floor_ts: "", floor_id: "" }])
  })

  it("dry runs read the adoption and rewind without writing a cursor, floor or key", async () => {
    const db = await freshDb()
    await insertUser(db, "old", "2026-08-01T09:00:00.000Z")
    await dbRun(
      db,
      `insert into "posthog_facts_cursor" ("stream", "last_ts", "last_id") values ('signup', ?, 'old')`,
      ["2026-08-01T09:00:00.000Z"],
    )
    const cap = captureSender()
    expect((await forwardFacts(db, cap.sender, { dry: true, reset: true })).sent.signup).toBe(0)
    expect(
      (await forwardFacts(db, cap.sender, { dry: true, reset: true, includeLegacy: true })).sent
        .signup,
    ).toBe(1)
    expect(cap.all()).toEqual([])
    expect(await dbAll(db, `select "floor_ts" from "posthog_facts_cursor"`)).toEqual([
      { floor_ts: null },
    ])
    expect(await dbAll(db, `select * from "posthog_facts_key"`)).toEqual([])
  })

  it("parses --include-legacy only beside --reset", () => {
    expect(parseFactsArgs(["--reset", "--include-legacy"])).toEqual({
      reset: true,
      includeLegacy: true,
    })
    expect(() => parseFactsArgs(["--include-legacy"])).toThrow("--include-legacy needs --reset")
  })
})

// Two runs at once serialize on the advisory lock, so each fact is sent once. The test owns a
// database of its own: migrations.test.ts drops every table of the shared one in parallel.
const pgUrl = process.env.TEST_DATABASE_URL
describe.skipIf(!pgUrl)("forwardFacts on postgres", () => {
  it("sends each fact once when two runs overlap", async () => {
    const admin = new pg.Pool({ connectionString: pgUrl, max: 1 })
    const name = `lcw_facts_forward_${process.pid}`
    await admin.query(`drop database if exists "${name}"`)
    await admin.query(`create database "${name}"`)
    const url = new URL(pgUrl!)
    url.pathname = `/${name}`
    const pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
    const db: Db = { kind: "postgres", pool }
    try {
      await migrate(db)
      await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
        grantedAt: "2026-08-21T09:00:00.000Z",
      })
      await insertUser(db, "u2", "2026-08-20T10:00:00.000Z")
      const sent: FactEvent[] = []
      const slow = async (events: FactEvent[]) => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        sent.push(...events)
      }
      await Promise.all([forwardFacts(db, slow), forwardFacts(db, slow)])
      expect(sent.map((e) => e.event).sort()).toEqual([
        "campaign_access_granted",
        "campaign_signup",
        "campaign_signup",
      ])
      expect(new Set(sent.map((e) => e.uuid)).size).toBe(3)
    } finally {
      await pool.end()
      await admin.query(`drop database "${name}"`)
      await admin.end()
    }
  })
})
