import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { dbRun, type Db } from "../src/api/db"
import { migrate } from "../src/api/migrate"
import { forwardFacts } from "../src/api/factsForward"
import { createPosthogFactsSender, type FactEvent } from "../src/api/posthog"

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
        timestamp: "2020-01-01T00:00:00.000Z",
        properties: { metrics_environment: "production" },
      },
      {
        event: "campaign_signup",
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

    const cap = captureSender()
    const summary = await forwardFacts(db, cap.sender)
    expect(summary.sent).toEqual({
      signup: 2,
      access_granted: 1,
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
          ["source", "referred", "lane", "type", "category", "awarded"].includes(k),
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

  it("rolls back every cursor when a later sender batch rejects", async () => {
    const db = await freshDb()
    await insertUser(db, "u1", "2026-08-20T09:00:00.000Z", {
      grantedAt: "2026-08-21T09:00:00.000Z",
    })
    let batches = 0
    await expect(forwardFacts(db, async () => {
      if (++batches === 2) throw new Error("capture unavailable")
    })).rejects.toThrow("capture unavailable")
    const replay = captureSender()
    const summary = await forwardFacts(db, replay.sender)
    expect(summary.sent.signup).toBe(1)
    expect(summary.sent.access_granted).toBe(1)
  })
})
