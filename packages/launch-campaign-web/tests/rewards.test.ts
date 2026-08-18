import { afterEach, describe, expect, it, vi } from "vitest"
import { REWARD_ACTION_TYPES } from "../lib/rewards/constants"
import { awardReward, listRewardActions, queuePosition, totalPoints } from "../src/api/rewards"
import { createTestBackend, mockXOAuth, signInWithMockedX, type TestBackend } from "./helpers"

afterEach(() => vi.unstubAllGlobals())

async function signedInBackend(): Promise<{ backend: TestBackend; cookie: string }> {
  const backend = await createTestBackend()
  mockXOAuth()
  const jar = await signInWithMockedX(backend)
  vi.unstubAllGlobals()
  return { backend, cookie: jar.header() }
}

const post = (backend: TestBackend, path: string, cookie: string) =>
  backend.handler(new Request(`${backend.baseURL}${path}`, { method: "POST", headers: { cookie } }))

describe("reward action types", () => {
  it("migration seed matches lib/rewards/constants", async () => {
    const { backend } = await signedInBackend()
    const rows = backend.db.database
      .prepare('SELECT id, label, points FROM "reward_action_type"')
      .all() as { id: string; label: string; points: number }[]
    expect(rows).toHaveLength(REWARD_ACTION_TYPES.length)
    for (const type of REWARD_ACTION_TYPES) {
      expect(rows).toContainEqual({ id: type.id, label: type.label, points: type.points })
    }
  })
})

describe("POST /api/actions/:action", () => {
  it("awards a client-asserted action exactly once", async () => {
    const { backend, cookie } = await signedInBackend()
    const first = await post(backend, "/api/actions/share-tag-on-x", cookie)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ awarded: true })

    const repeat = await post(backend, "/api/actions/share-tag-on-x", cookie)
    expect(await repeat.json()).toEqual({ awarded: false })
  })

  it("rejects unknown and non-client-assertable actions", async () => {
    const { backend, cookie } = await signedInBackend()
    // enable-push-notifications is server-awarded by the subscription upload, not assertable.
    for (const action of [
      "add-email",
      "invite-signup",
      "past-zkmoney-user",
      "enable-push-notifications",
      "nope",
    ]) {
      const res = await post(backend, `/api/actions/${action}`, cookie)
      expect(res.status).toBe(400)
    }
  })

  it("rejects without a session", async () => {
    const backend = await createTestBackend()
    const res = await post(backend, "/api/actions/share-tag-on-x", "")
    expect(res.status).toBe(401)
  })
})

describe("GET /api/rewards", () => {
  it("serves only the queue position; actions and points stay server-side", async () => {
    const { backend, cookie } = await signedInBackend()
    await post(backend, "/api/actions/share-tag-on-x", cookie)
    // The push reward arrives via the real subscription upload.
    await backend.handler(
      new Request(`${backend.baseURL}/api/push/subscriptions`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          endpoint: "https://push.example/reg/rewards-test",
          keys: { p256dh: "k", auth: "a" },
        }),
      }),
    )

    // The endpoint serves only what the client consumes: the queue position.
    const res = await backend.handler(
      new Request(`${backend.baseURL}/api/rewards`, { headers: { cookie } }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ queuePosition: 1 })

    // The actions themselves stay server-side, with points from the type table.
    const db = { kind: "sqlite" as const, database: backend.db.database }
    const userId = (backend.db.database.prepare('SELECT id FROM "user"').get() as { id: string }).id
    const actions = await listRewardActions(db, userId)
    expect(actions.map((a) => a.typeId).sort()).toEqual([
      "enable-push-notifications",
      "share-tag-on-x",
    ])
    expect(totalPoints(actions)).toBe(250)

    // The running total on the user row tracks the same sum.
    const row = backend.db.database.prepare('SELECT points FROM "user"').get() as { points: number }
    expect(row.points).toBe(250)
  })
})

describe("queuePosition", () => {
  it("ranks by sign-up order, ties broken by id", async () => {
    const { backend } = await signedInBackend()
    const db = { kind: "sqlite" as const, database: backend.db.database }
    const insertUser = backend.db.database.prepare(
      `INSERT INTO "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at")
       VALUES (?, ?, ?, 0, ?, ?)`,
    )
    // The OAuth user signed up first; these three follow, the last two at the same instant.
    insertUser.run("later-1", "Later One", "l1@x.invalid", "2099-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z")
    insertUser.run("tie-b", "Tie B", "tb@x.invalid", "2099-01-02T00:00:00.000Z", "2099-01-02T00:00:00.000Z")
    insertUser.run("tie-a", "Tie A", "ta@x.invalid", "2099-01-02T00:00:00.000Z", "2099-01-02T00:00:00.000Z")

    expect(await queuePosition(db, "later-1")).toBe(2)
    expect(await queuePosition(db, "tie-a")).toBe(3)
    expect(await queuePosition(db, "tie-b")).toBe(4)
    expect(await queuePosition(db, "nobody")).toBeNull()
  })

  it("passes one sign-up slot per QUEUE_SPREAD_FACTOR net points, ties to the earlier sign-up", async () => {
    const { backend } = await signedInBackend()
    const db = { kind: "sqlite" as const, database: backend.db.database }
    const insertUser = backend.db.database.prepare(
      `INSERT INTO "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at")
       VALUES (?, ?, ?, 0, ?, ?)`,
    )
    // The OAuth user signed up first (rank 1, score 100); these follow at scores 200/300/400.
    insertUser.run("q-1", "Q One", "q1@x.invalid", "2099-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z")
    insertUser.run("q-2", "Q Two", "q2@x.invalid", "2099-01-02T00:00:00.000Z", "2099-01-02T00:00:00.000Z")
    insertUser.run("q-3", "Q Three", "q3@x.invalid", "2099-01-03T00:00:00.000Z", "2099-01-03T00:00:00.000Z")
    const setPoints = backend.db.database.prepare('UPDATE "user" SET points = ? WHERE id = ?')

    // 150 points drops q-3's score to 250: past q-2 (300), not past q-1 (200).
    setPoints.run(150, "q-3")
    expect(await queuePosition(db, "q-3")).toBe(3)
    expect(await queuePosition(db, "q-2")).toBe(4)

    // Exactly 100 points ties q-1's score; the earlier sign-up keeps the spot.
    setPoints.run(100, "q-2")
    expect(await queuePosition(db, "q-1")).toBe(2)
    expect(await queuePosition(db, "q-2")).toBe(3)

    // One more point passes it.
    setPoints.run(101, "q-2")
    expect(await queuePosition(db, "q-2")).toBe(2)
    expect(await queuePosition(db, "q-1")).toBe(3)
  })
})

describe("add-email reward via update-user", () => {
  it("awards once with the address inlined", async () => {
    const { backend, cookie } = await signedInBackend()
    const save = (email: string) =>
      backend.handler(
        new Request(`${backend.baseURL}/api/auth/update-user`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ contactEmail: email }),
        }),
      )
    expect((await save("goose@pond.example")).status).toBe(200)
    expect((await save("other@pond.example")).status).toBe(200)

    const rows = backend.db.database
      .prepare('SELECT type_id, email FROM "reward_action" WHERE type_id = \'add-email\'')
      .all() as { type_id: string; email: string }[]
    expect(rows).toEqual([{ type_id: "add-email", email: "goose@pond.example" }])
  })
})

describe("awardReward invite-signup dedupe", () => {
  it("allows one reward per invited user, not one total", async () => {
    const { backend } = await signedInBackend()
    const db = { kind: "sqlite" as const, database: backend.db.database }
    const insertUser = backend.db.database.prepare(
      `INSERT INTO "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at")
       VALUES (?, ?, ?, 0, datetime('now'), datetime('now'))`,
    )
    insertUser.run("inviter", "Inviter", "inviter@x.invalid")
    insertUser.run("friend-1", "Friend One", "f1@x.invalid")
    insertUser.run("friend-2", "Friend Two", "f2@x.invalid")

    const award = (invitedUserId: string, invitedUserHandle: string) =>
      awardReward(db, { userId: "inviter", typeId: "invite-signup", invitedUserId, invitedUserHandle })

    expect(await award("friend-1", "friend1")).toBe(true)
    expect(await award("friend-1", "friend1")).toBe(false)
    expect(await award("friend-2", "friend2")).toBe(true)

    const actions = await listRewardActions(db, "inviter")
    expect(actions.map((a) => a.typeId)).toEqual(["invite-signup", "invite-signup"])
    expect(totalPoints(actions)).toBe(500)
    // Two recorded awards bumped the running total; the deduped repeat did not.
    const points = (userId: string) =>
      (backend.db.database.prepare('SELECT points FROM "user" WHERE id = ?').get(userId) as { points: number }).points
    expect(points("inviter")).toBe(500)
    expect(points("friend-1")).toBe(0)
    // The invited users' identities never leave the server (dedupe stays DB-side).
    for (const action of actions) {
      expect(action).not.toHaveProperty("invitedUserId")
      expect(action).not.toHaveProperty("invitedUserHandle")
    }
  })
})
