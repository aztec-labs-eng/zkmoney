import { afterAll, beforeEach, expect, it } from "vitest"

import { SETTLE_MS, forwardFacts, type FactEvent } from "../src/analytics/posthogFacts.js"
import { createPool } from "../src/db/pool.js"
import { IdentityHasher } from "../src/stores/identityHash.js"
import { PgNamePolicyStore } from "../src/stores/PgNamePolicyStore.js"
import { TEST_PEPPER } from "./harness/config.js"

const pool = createPool()
const hasher = new IdentityHasher(TEST_PEPPER)
let batches: FactEvent[][] = []
const record = async (events: FactEvent[]) => void batches.push(events)
const later = () => Date.now() + 2 * SETTLE_MS
const sent = () => batches.flat()

async function writeFacts(suffix: string) {
  await pool.query(
    `INSERT INTO name_grants (token_hash, name_hash, kind, expires_at)
     VALUES (sha256($1::bytea), sha256($2::bytea), 'drawn', now() + interval '1 day')`,
    [Buffer.from(`token-${suffix}`), Buffer.from(`name-${suffix}`)],
  )
  await pool.query(
    `INSERT INTO invite_codes (code, subject) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [`code-${suffix}`, `0xinviter${suffix}`],
  )
  await pool.query(
    `INSERT INTO referrals (invited_subject, code, inviter_subject, credited_at)
     VALUES ($1, $2, $3, now())`,
    [`digest-${suffix}`, `code-${suffix}`, `0xinviter${suffix}`],
  )
  await pool.query(
    `INSERT INTO eligibility_claims (category, nullifier, subject, merkle_root)
     VALUES (1, $1, $2, '\\x01')`,
    [Buffer.from(`nullifier-${suffix}`), `0xclaimer${suffix}`],
  )
  await pool.query(`INSERT INTO entitlements (subject, camp) VALUES ($1, 'invites')`, [
    `0xinviter${suffix}`,
  ])
}

beforeEach(async () => {
  batches = []
  await pool.query(
    `TRUNCATE posthog_facts_cursor, name_grants, referrals, invite_codes, eligibility_claims, entitlements`,
  )
})
afterAll(() => pool.end())

it("sends nothing from before its first pass, then each later fact once", async () => {
  await writeFacts("old")
  await pool.query(`UPDATE name_grants SET created_at = now() - interval '1 hour'`)
  await pool.query(`UPDATE referrals SET credited_at = now() - interval '1 hour'`)
  await pool.query(`UPDATE eligibility_claims SET created_at = now() - interval '1 hour'`)
  await pool.query(`UPDATE entitlements SET granted_at = now() - interval '1 hour'`)
  expect(await forwardFacts(pool, record, hasher)).toEqual({
    tag_drawn: 0,
    referral_credited: 0,
    past_user_claimed: 0,
    tag_earned: 0,
  })

  await writeFacts("new")
  // A copied claim has no root.
  await pool.query(`INSERT INTO eligibility_claims (category, nullifier) VALUES (1, '\\x02')`)
  expect(await forwardFacts(pool, record, hasher, later())).toEqual({
    tag_drawn: 1,
    referral_credited: 1,
    past_user_claimed: 1,
    tag_earned: 1,
  })
  const today = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`
  expect(
    sent().map(({ event, timestamp, properties }) => ({ event, timestamp, properties })),
  ).toEqual([
    { event: "account_tag_drawn", timestamp: today, properties: {} },
    { event: "account_referral_credited", timestamp: today, properties: {} },
    { event: "account_past_user_claimed", timestamp: today, properties: {} },
    { event: "account_tag_earned", timestamp: today, properties: { camp: "invites" } },
  ])
  expect(JSON.stringify(sent())).not.toMatch(/0xinviter|0xclaimer|digest-/)

  batches = []
  await forwardFacts(pool, record, hasher, later())
  expect(sent()).toEqual([])
})

it("holds a fact inside the settle window until a later pass", async () => {
  await forwardFacts(pool, record, hasher)
  await writeFacts("a")
  await forwardFacts(pool, record, hasher)
  expect(sent()).toEqual([])
  await forwardFacts(pool, record, hasher, later())
  expect(sent()).toHaveLength(4)
})

it("keeps a failed stream's cursor and resends the same events", async () => {
  await forwardFacts(pool, record, hasher)
  await writeFacts("a")
  const failing = async (events: FactEvent[]) => {
    if (events[0]!.event === "account_tag_drawn") throw new Error("posthog batch failed: 503")
    await record(events)
  }
  await expect(forwardFacts(pool, failing, hasher, later())).rejects.toThrow("tag_drawn")
  expect(sent().map((e) => e.event)).not.toContain("account_tag_drawn")
  const others = sent().length

  await forwardFacts(pool, record, hasher, later())
  const [drawn] = sent().slice(others)
  expect(drawn!.event).toBe("account_tag_drawn")
  expect(drawn!.uuid).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )

  // A batch PostHog took but whose reply was lost goes again under the same UUIDs.
  await pool.query(`UPDATE posthog_facts_cursor SET last_ts = '-infinity', last_id = ''`)
  batches = []
  await forwardFacts(pool, record, hasher, later())
  expect(sent().find((e) => e.event === "account_tag_drawn")!.uuid).toBe(drawn!.uuid)
})

it("leaves every stream to the replica already forwarding", async () => {
  const other = await pool.connect()
  try {
    await other.query("BEGIN")
    await other.query("SELECT pg_advisory_xact_lock(727029)")
    await forwardFacts(pool, record, hasher)
    const { rows } = await pool.query("SELECT stream FROM posthog_facts_cursor")
    expect(rows).toEqual([])
  } finally {
    await other.query("ROLLBACK")
    other.release()
  }
})

it("keeps an expired draw until it is sent, for at most a week past expiry", async () => {
  const policy = new PgNamePolicyStore(pool)
  const draw = (name: string, expiredAgo: string) =>
    pool.query(
      `INSERT INTO name_grants (token_hash, name_hash, kind, expires_at)
       VALUES (sha256($1::bytea), sha256($1::bytea), 'drawn', now() - $2::interval)`,
      [Buffer.from(name), expiredAgo],
    )
  // Forwarding off: no cursor, nothing waits.
  await draw("off", "1 hour")
  expect(await policy.deleteExpiredDrawnGrants()).toBe(1)

  await pool.query(`INSERT INTO posthog_facts_cursor VALUES ('tag_drawn', '-infinity', '')`)
  await draw("unsent", "1 hour")
  await draw("stale", "8 days")
  expect(await policy.deleteExpiredDrawnGrants()).toBe(1)

  await forwardFacts(pool, record, hasher, later())
  expect(sent().map((e) => e.event)).toEqual(["account_tag_drawn"])
  expect(await policy.deleteExpiredDrawnGrants()).toBe(1)
})
