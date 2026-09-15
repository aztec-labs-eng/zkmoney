import { DatabaseSync } from "node:sqlite"
import { expect, it, vi } from "vitest"
import { forwardFacts } from "../src/api/factsForward"
import { migrate } from "../src/api/migrate"
import { createConfiguredFactsSender } from "../src/api/posthog"
import type { Db } from "../src/api/db"

it("catches up 48,000 historical facts over normal runs, then emits no batches", async () => {
  const database = new DatabaseSync(":memory:")
  const db: Db = { kind: "sqlite", database }
  await migrate(db)
  const timestamp = "2020-01-01T15:30:00.000Z"
  database.exec("begin")
  const user = database.prepare(
    "insert into \"user\" (id, name, sign_in_identifier, email_verified, created_at, updated_at, access_granted_at, access_granted_lane) values (?, ?, ?, false, ?, ?, ?, 'queue')",
  )
  const reward = database.prepare(
    "insert into reward_action (id, user_id, type_id, created_at) values (?, ?, 'past-zkmoney-user', ?)",
  )
  const eligibility = database.prepare(
    "insert into eligibility_claim (id, user_id, category, nullifier, merkle_root, proof, created_at) values (?, ?, 1, ?, 'root', 'proof', ?)",
  )
  const link = database.prepare(
    "insert into invite_link (id, code, user_id, source_type, created_at) values (?, ?, ?, 'general-invite', ?)",
  )
  const visit = database.prepare(
    "insert into invite_link_visit (id, invite_link_id, visited_at) values (?, ?, ?)",
  )
  const referral = database.prepare(
    "insert into invite_referral (id, invite_link_id, inviter_user_id, invited_user_id, created_at) values (?, ?, ?, ?, ?)",
  )
  const push = database.prepare(
    "insert into push_notification (id, user_id, title, status, created_at, delivered_at, clicked_at) values (?, ?, 'title', 'sent', ?, ?, ?)",
  )
  for (let i = 0; i < 6000; i++) {
    const id = String(i).padStart(5, "0")
    user.run(id, id, `${id}@example.invalid`, timestamp, timestamp, timestamp)
    reward.run(id, id, timestamp)
    eligibility.run(id, id, id, timestamp)
    link.run(id, id, id, timestamp)
    visit.run(id, id, timestamp)
    referral.run(id, id, id, id, timestamp)
    push.run(id, id, timestamp, timestamp, timestamp)
  }
  database.exec("commit")
  let delivered = 0
  const fetcher = vi.fn(async (_url, init) => {
    const batch = JSON.parse(init.body).batch
    delivered += batch.length
    expect(
      batch.every(
        (event: { timestamp: string; distinct_id: string }) =>
          event.timestamp === "2020-01-01T00:00:00.000Z" && event.distinct_id === "campaign",
      ),
    ).toBe(true)
    return { ok: true }
  })
  vi.stubGlobal("fetch", fetcher)
  try {
    const sender = createConfiguredFactsSender({
      key: "test",
      host: "https://posthog.invalid",
      environment: "staging",
    })
    const start = performance.now()
    const dry = await forwardFacts(db, sender, { dry: true })
    expect(Object.values(dry.sent)).toEqual(Array(8).fill(5000))
    expect(fetcher).not.toHaveBeenCalled()
    expect(Object.values((await forwardFacts(db, sender)).sent)).toEqual(Array(8).fill(5000))
    expect(Object.values((await forwardFacts(db, sender)).sent)).toEqual(Array(8).fill(1000))
    expect(delivered).toBe(48000)
    expect(fetcher).toHaveBeenCalledTimes(16)
    expect(Object.values((await forwardFacts(db, sender)).sent)).toEqual(Array(8).fill(0))
    expect(fetcher).toHaveBeenCalledTimes(16)
    console.info(
      `48,000-fact workload, SQLite and mocked HTTP: ${Math.round(
        performance.now() - start,
      )} ms for dry run, two catch-up runs, and empty run`,
    )
  } finally {
    vi.unstubAllGlobals()
    database.close()
  }
}, 30_000)
