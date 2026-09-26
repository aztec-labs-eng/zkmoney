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
  parseFactsKey,
  runFactsForward,
} from "../src/api/factsForward"
import { createPosthogFactsSender, type FactEvent } from "../src/api/posthog"

/** RFC 9562 version 8 layout. */
const UUID_V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Synthetic keys, in the form seed-secrets.sh generates.
const KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
const OTHER_KEY = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100"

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

/** Everything a rejected run must leave as it was. */
async function keyState(db: Db) {
  return {
    cursors: await dbAll(db, `select * from "posthog_facts_cursor" order by "stream"`),
    binding: await dbAll(db, `select * from "posthog_facts_binding"`),
    stored: await dbAll(db, `select * from "posthog_facts_key"`),
  }
}

function thrown(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    return (error as Error).message
  }
  return ""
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
    expect((await forwardFacts(db, sender, KEY, { dry: true })).sent.signup).toBe(2)
    expect(fetchFn).not.toHaveBeenCalled()
    expect((await forwardFacts(db, sender, KEY)).sent.signup).toBe(2)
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
    expect((await forwardFacts(db, sender, KEY)).sent.signup).toBe(0)
    expect((await forwardFacts(db, sender, KEY, { reset: true })).sent.signup).toBe(2)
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
    const summary = await forwardFacts(db, cap.sender, KEY)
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
    await forwardFacts(db, cap.sender, KEY)
    expect(cap.all()).toHaveLength(1)

    const again = captureSender()
    expect((await forwardFacts(db, again.sender, KEY)).sent.signup).toBe(0)
    expect(again.all()).toHaveLength(0)

    await insertUser(db, "u2", "2026-08-21T09:15:00.000Z")
    const delta = captureSender()
    expect((await forwardFacts(db, delta.sender, KEY)).sent.signup).toBe(1)
  })

  it("--dry reports without advancing; --reset rebuilds the copy from scratch", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:15:00.000Z")
    const dry = captureSender()
    expect((await forwardFacts(db, dry.sender, KEY, { dry: true })).sent.signup).toBe(1)
    expect(dry.all()).toHaveLength(0)

    const first = captureSender()
    expect((await forwardFacts(db, first.sender, KEY)).sent.signup).toBe(1)
    const rebuilt = captureSender()
    expect((await forwardFacts(db, rebuilt.sender, KEY, { reset: true })).sent.signup).toBe(1)
  })

  it("respects the per-stream limit and resumes where it left off", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    await insertUser(db, "u2", "2026-08-20T10:00:00.000Z")
    await insertUser(db, "u3", "2026-08-20T11:00:00.000Z")
    const cap = captureSender()
    expect((await forwardFacts(db, cap.sender, KEY, { limit: 2 })).sent.signup).toBe(2)
    expect((await forwardFacts(db, cap.sender, KEY, { limit: 2 })).sent.signup).toBe(1)
    expect((await forwardFacts(db, cap.sender, KEY, { limit: 2 })).sent.signup).toBe(0)
  })

  it("gives each fact a keyed UUID that is stable across runs and resets and differs per stream", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
      grantedAt: "2026-08-21T09:00:00.000Z",
    })
    const first = captureSender()
    await forwardFacts(db, first.sender, KEY)
    const [signup, grant] = first.all()
    expect(signup.uuid).toMatch(UUID_V8)
    expect(grant.uuid).toMatch(UUID_V8)
    // One user row feeds two facts; nothing shared between them joins the two.
    expect(signup.uuid).not.toBe(grant.uuid)
    expect(JSON.stringify(first.all())).not.toContain("u1")

    const replay = captureSender()
    await forwardFacts(db, replay.sender, KEY, { reset: true })
    expect(replay.all()).toEqual(first.all())

    // Another key derives other UUIDs for the same ids.
    const other = await freshDb()
    await insertUser(other, "u1", "2026-08-20T09:00:00.000Z")
    const elsewhere = captureSender()
    await forwardFacts(other, elsewhere.sender, OTHER_KEY)
    expect(elsewhere.all()[0].uuid).not.toBe(signup.uuid)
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
    const error = await forwardFacts(db, failing, KEY).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(FactsForwardError)
    expect((error as FactsForwardError).summary).toMatchObject({
      failed: ["access_granted"],
      sent: { signup: 1, access_granted: 0 },
    })

    const retry = captureSender()
    const summary = await forwardFacts(db, retry.sender, KEY)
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
    const error = await runFactsForward(db, [], failing, async () => KEY).catch((e: unknown) => e)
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
    await expect(forwardFacts(db, lost, KEY)).rejects.toBeInstanceOf(FactsForwardError)
    const retry = captureSender()
    await forwardFacts(db, retry.sender, KEY)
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
    expect(
      (await forwardFacts(db, cap.sender, KEY, { now: () => stamped + 1000 })).sent.signup,
    ).toBe(0)
    expect(
      (await forwardFacts(db, cap.sender, KEY, { now: () => stamped + SETTLE_MS })).sent.signup,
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
    expect((await forwardFacts(db, first.sender, KEY)).sent.signup).toBe(1)
    expect(first.all().map((e) => e.timestamp)).toEqual(["2026-08-10T00:00:00.000Z"])

    const dry = captureSender()
    expect((await forwardFacts(db, dry.sender, KEY, { reset: true, dry: true })).sent.signup).toBe(
      1,
    )
    const reset = captureSender()
    expect((await forwardFacts(db, reset.sender, KEY, { reset: true })).sent.signup).toBe(1)
    // Only the identified fact is sent again, as the same event; "old" is never duplicated.
    expect(reset.all()).toEqual(first.all())

    const everything = captureSender()
    const all = await forwardFacts(db, everything.sender, KEY, { reset: true, includeLegacy: true })
    expect(all.sent.signup).toBe(2)
    expect(
      await dbAll(
        db,
        `select "floor_ts", "floor_id" from "posthog_facts_cursor" where "stream" = 'signup'`,
      ),
    ).toEqual([{ floor_ts: "", floor_id: "" }])
  })

  it("dry runs read the adoption and rewind without writing a cursor, floor or binding", async () => {
    const db = await freshDb()
    await insertUser(db, "old", "2026-08-01T09:00:00.000Z")
    await dbRun(
      db,
      `insert into "posthog_facts_cursor" ("stream", "last_ts", "last_id") values ('signup', ?, 'old')`,
      ["2026-08-01T09:00:00.000Z"],
    )
    const cap = captureSender()
    expect((await forwardFacts(db, cap.sender, KEY, { dry: true, reset: true })).sent.signup).toBe(
      0,
    )
    expect(
      (await forwardFacts(db, cap.sender, KEY, { dry: true, reset: true, includeLegacy: true }))
        .sent.signup,
    ).toBe(1)
    expect(cap.all()).toEqual([])
    expect(await dbAll(db, `select "floor_ts" from "posthog_facts_cursor"`)).toEqual([
      { floor_ts: null },
    ])
    expect(await dbAll(db, `select * from "posthog_facts_binding"`)).toEqual([])
  })

  it("parses --include-legacy only beside --reset", () => {
    expect(parseFactsArgs(["--reset", "--include-legacy"])).toEqual({
      reset: true,
      includeLegacy: true,
    })
    expect(() => parseFactsArgs(["--include-legacy"])).toThrow("--include-legacy needs --reset")
  })
})

describe("facts key", () => {
  it("derives UUIDs from the key's text, as the forwarder that stored it in the database did", () => {
    // Pinned: a change here changes the UUID of every fact already exported.
    expect(factUuid(KEY, "signup", "u1")).toBe("c7379577-8153-83b1-bd87-39351a7dfea3")
    expect(factUuid(KEY, "access_granted", "u1")).toBe("e69dc333-56ae-8f81-966f-12554c9b65ba")
  })

  it("accepts only 64 lowercase hex characters and never repeats the value", async () => {
    expect(parseFactsKey(KEY, "K")).toBe(KEY)
    expect(thrown(() => parseFactsKey(undefined, "K"))).toBe("K is not set")
    expect(thrown(() => parseFactsKey("", "K"))).toBe("K is not set")
    for (const bad of [
      "REPLACE",
      KEY.toUpperCase(),
      `${KEY}\n`,
      ` ${KEY}`,
      KEY.slice(1),
      `${KEY.slice(1)}g`,
    ]) {
      const message = thrown(() => parseFactsKey(bad, "K"))
      expect(message).toBe("K is malformed: expected 64 lowercase hex characters")
    }
    // forwardFacts checks the key it is handed, before touching the database.
    const db = await freshDb()
    await expect(forwardFacts(db, captureSender().sender, `${KEY}\n`)).rejects.toThrow(
      "the facts key is malformed",
    )
    expect(await keyState(db)).toEqual({ cursors: [], binding: [], stored: [] })
  })

  it("binds a new database on its first live run and stores no key", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    const dry = await forwardFacts(db, captureSender().sender, KEY, { dry: true })
    expect(dry.keyBinding).toBe("would bind")
    expect(await keyState(db)).toEqual({ cursors: [], binding: [], stored: [] })

    const first = captureSender()
    expect((await forwardFacts(db, first.sender, KEY)).keyBinding).toBe("bound")
    expect(first.all().map((e) => e.uuid)).toEqual([factUuid(KEY, "signup", "u1")])
    const binding = await dbAll(db, `select * from "posthog_facts_binding"`)
    expect(binding).toMatchObject([{ id: 1, bound_from: "new" }])
    expect(JSON.stringify(await keyState(db))).not.toContain(KEY)
    expect((await forwardFacts(db, captureSender().sender, KEY)).keyBinding).toBe("matched")
  })

  it("refuses another key before sending or moving a cursor, floor or binding", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    await forwardFacts(db, captureSender().sender, KEY)
    await insertUser(db, "u2", "2026-08-21T09:00:00.000Z")
    const before = await keyState(db)
    for (const options of [
      {},
      { dry: true },
      { reset: true },
      { reset: true, includeLegacy: true },
    ]) {
      const cap = captureSender()
      await expect(forwardFacts(db, cap.sender, OTHER_KEY, options)).rejects.toThrow(
        "does not match the key this database is bound to",
      )
      expect(cap.all()).toEqual([])
    }
    expect(await keyState(db)).toEqual(before)

    const resumed = captureSender()
    await forwardFacts(db, resumed.sender, KEY)
    expect(resumed.all().map((e) => e.uuid)).toEqual([factUuid(KEY, "signup", "u2")])
  })

  it("moves a stored key out of the database only when given that key, keeping its UUIDs", async () => {
    // As a forwarder before migration 0022 left it: its key stored, "u1" sent under it.
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    await insertUser(db, "u2", "2026-08-21T09:00:00.000Z")
    await dbRun(db, `insert into "posthog_facts_key" ("id", "secret") values (1, ?)`, [KEY])
    await dbRun(
      db,
      `insert into "posthog_facts_cursor" ("stream", "last_ts", "last_id", "floor_ts", "floor_id")
       values ('signup', ?, 'u1', '', '')`,
      ["2026-08-20T09:00:00.000Z"],
    )
    const before = await keyState(db)
    const wrong = captureSender()
    for (const options of [{}, { dry: true }, { reset: true }]) {
      await expect(forwardFacts(db, wrong.sender, OTHER_KEY, options)).rejects.toThrow(
        "does not match the key this database already used",
      )
    }
    expect(wrong.all()).toEqual([])
    expect((await forwardFacts(db, wrong.sender, KEY, { dry: true })).keyBinding).toBe("would move")
    expect(await keyState(db)).toEqual(before)

    const moved = captureSender()
    expect((await forwardFacts(db, moved.sender, KEY)).keyBinding).toBe("moved")
    expect(moved.all().map((e) => e.uuid)).toEqual([factUuid(KEY, "signup", "u2")])
    expect(await dbAll(db, `select * from "posthog_facts_key"`)).toEqual([])
    expect(await dbAll(db, `select "bound_from" from "posthog_facts_binding"`)).toEqual([
      { bound_from: "posthog_facts_key" },
    ])

    // A reset resends "u1" under the UUID its first copy carried.
    const replay = captureSender()
    await forwardFacts(db, replay.sender, KEY, { reset: true })
    expect(replay.all().map((e) => e.uuid)).toEqual([
      "c7379577-8153-83b1-bd87-39351a7dfea3",
      factUuid(KEY, "signup", "u2"),
    ])
    await expect(forwardFacts(db, captureSender().sender, OTHER_KEY)).rejects.toThrow("bound to")
  })

  it("refuses a database that sent identified facts but lost its binding", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    await forwardFacts(db, captureSender().sender, KEY)
    await dbRun(db, `delete from "posthog_facts_binding"`)
    await insertUser(db, "u2", "2026-08-21T09:00:00.000Z")
    const before = await keyState(db)
    const cap = captureSender()
    for (const options of [{}, { dry: true }]) {
      await expect(forwardFacts(db, cap.sender, KEY, options)).rejects.toThrow(
        "has sent facts with UUIDs but has no key binding",
      )
    }
    expect(cap.all()).toEqual([])
    expect(await keyState(db)).toEqual(before)
  })

  it("stops sending when the binding changes during a run", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
      grantedAt: "2026-08-21T09:00:00.000Z",
    })
    const sent: FactEvent[] = []
    const rebinding = async (events: FactEvent[]) => {
      sent.push(...events)
      await dbRun(db, `update "posthog_facts_binding" set "key_check" = 'replaced'`)
    }
    const error = await forwardFacts(db, rebinding, KEY).catch((e: unknown) => e)
    expect((error as FactsForwardError).summary.failed).toEqual(["access_granted"])
    expect((error as Error).message).toContain("changed during this run")
    expect(sent.map((e) => e.event)).toEqual(["campaign_signup"])
  })

  it("reads the key only when forwarding is on, and a missing key sends and writes nothing", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z")
    const loadKey = vi.fn(async () => KEY)
    expect(await runFactsForward(db, [], null, loadKey)).toContain("forwarding is off")
    expect(loadKey).not.toHaveBeenCalled()

    const cap = captureSender()
    const missing = async () => parseFactsKey(undefined, "FACTS_UUID_KEY")
    await expect(runFactsForward(db, [], cap.sender, missing)).rejects.toThrow(
      "FACTS_UUID_KEY is not set",
    )
    await expect(runFactsForward(db, ["--dry"], cap.sender, missing)).rejects.toThrow("not set")
    expect(cap.all()).toEqual([])
    expect(await keyState(db)).toEqual({ cursors: [], binding: [], stored: [] })

    const report = await runFactsForward(db, ["--dry"], cap.sender, loadKey)
    expect(report).toMatch(/^would forward\nkey: would bind\nsignup: 1\n/)
    expect(await runFactsForward(db, [], cap.sender, loadKey)).toMatch(/^forwarded\nkey: bound\n/)
  })
})

// Two runs at once serialize on the advisory lock, so each fact is sent once. Each test owns a
// database of its own: migrations.test.ts drops every table of the shared one in parallel.
const pgUrl = process.env.TEST_DATABASE_URL

async function withPgDatabase(suffix: string, fn: (db: Db) => Promise<void>) {
  const admin = new pg.Pool({ connectionString: pgUrl, max: 1 })
  const name = `lcw_facts_${suffix}_${process.pid}`
  await admin.query(`drop database if exists "${name}"`)
  await admin.query(`create database "${name}"`)
  const url = new URL(pgUrl!)
  url.pathname = `/${name}`
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
  try {
    const db: Db = { kind: "postgres", pool }
    await migrate(db)
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
      grantedAt: "2026-08-21T09:00:00.000Z",
    })
    await insertUser(db, "u2", "2026-08-20T10:00:00.000Z")
    await fn(db)
  } finally {
    await pool.end()
    await admin.query(`drop database "${name}"`)
    await admin.end()
  }
}

describe.skipIf(!pgUrl)("forwardFacts on postgres", () => {
  const sent: FactEvent[] = []
  const slow = async (events: FactEvent[]) => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    sent.push(...events)
  }
  afterEach(() => {
    sent.length = 0
  })

  it("sends each fact once when two runs overlap", async () => {
    await withPgDatabase("overlap", async (db) => {
      await Promise.all([forwardFacts(db, slow, KEY), forwardFacts(db, slow, KEY)])
      expect(sent.map((e) => e.event).sort()).toEqual([
        "campaign_access_granted",
        "campaign_signup",
        "campaign_signup",
      ])
      expect(new Set(sent.map((e) => e.uuid)).size).toBe(3)
    })
  })

  it("binds one key when two first runs race with different keys", async () => {
    await withPgDatabase("race", async (db) => {
      const runs = await Promise.allSettled([
        forwardFacts(db, slow, KEY),
        forwardFacts(db, slow, OTHER_KEY),
      ])
      const won = runs.findIndex((r) => r.status === "fulfilled")
      const lost = runs.find((r) => r.status === "rejected") as PromiseRejectedResult
      expect(won).not.toBe(-1)
      expect(String(lost?.reason)).toContain("does not match the key this database is bound to")
      const key = [KEY, OTHER_KEY][won]
      expect(sent.map((e) => e.uuid).sort()).toEqual(
        [
          factUuid(key, "signup", "u1"),
          factUuid(key, "signup", "u2"),
          factUuid(key, "access_granted", "u1"),
        ].sort(),
      )
      expect(await dbAll(db, `select count(*) as "n" from "posthog_facts_binding"`)).toEqual([
        { n: "1" },
      ])
    })
  })
})
