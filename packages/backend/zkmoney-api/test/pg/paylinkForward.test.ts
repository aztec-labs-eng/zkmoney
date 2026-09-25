/**
 * The acknowledged paylink → PostHog export on real PostgreSQL: the cursor moves only over batches
 * PostHog acknowledged, a refused batch is resent under the same uuids, young rows wait out the
 * delay, and two replicas never both send.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import pg from "pg"

import { PosthogForwarder, type PosthogConfig } from "../../src/posthog/forwarder.js"
import { forwardPaylinkEvents, paylinkEventUuid } from "../../src/posthog/paylinkForward.js"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
afterAll(() => pool.end())

const PEPPER = "export-pepper-0123456789abcdef0123456789"
const CONFIG: PosthogConfig = {
  environment: "staging",
  apiKey: "phc_test",
  host: "http://posthog.test",
  flushIntervalMs: 60_000,
  maxBatch: 100,
  maxQueue: 100,
}

interface Sent {
  uuid: string
  event: string
  distinct_id: string
  timestamp: string
  properties: Record<string, unknown>
}

/** A PostHog stand-in answering each post from `replies` (acknowledged when exhausted). */
function capture(replies: Response[] = []) {
  const posts: { historical: boolean; batch: Sent[] }[] = []
  const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    posts.push({ historical: body.historical_migration === true, batch: body.batch })
    return replies.shift() ?? new Response('{"status":"Ok"}', { status: 200 })
  })
  return { posts, forwarder: new PosthogForwarder(CONFIG, fetchFn, vi.fn()) }
}

async function insert(stage: string, pid: string, age: string, bucket = "<50"): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, app_version, ts_hour)
     VALUES ($1, $2, 'direct', $3, 'dev', date_trunc('hour', now() - $4::interval))
     RETURNING id`,
    [pid, stage, bucket, age],
  )
  return String(rows[0].id)
}

const cursorRow = async () =>
  (
    await pool.query(
      `SELECT last_forwarded_id::text AS cursor, attempts, last_error FROM posthog_paylink_cursor`,
    )
  ).rows[0]

const errors = vi.spyOn(console, "error").mockImplementation(() => {})

beforeEach(async () => {
  await pool.query("TRUNCATE paylink_events RESTART IDENTITY")
  await pool.query(
    `UPDATE posthog_paylink_cursor SET last_forwarded_id = 0, attempts = 0, last_error = NULL`,
  )
  errors.mockClear()
})

describe("acknowledged paylink export", () => {
  it("holds the cursor through an outage and resends the same events once PostHog is back", async () => {
    const created = await insert("created", "pid-a", "3 days")
    const opened = await insert("link_opened", "pid-a", "2 days", "unknown")
    const claimed = await insert("claimed", "pid-a", "2 days")

    const outage = capture([
      new Response("unavailable", { status: 503 }),
      new Response('{"status":0}', { status: 200 }),
    ])
    expect(await forwardPaylinkEvents(pool, outage.forwarder, PEPPER)).toBe(0)
    expect(await forwardPaylinkEvents(pool, outage.forwarder, PEPPER)).toBe(0)
    expect(await cursorRow()).toEqual({ cursor: "0", attempts: 2, last_error: "not_acknowledged" })

    const recovered = capture()
    expect(await forwardPaylinkEvents(pool, recovered.forwarder, PEPPER)).toBe(3)
    expect(await cursorRow()).toEqual({ cursor: claimed, attempts: 0, last_error: null })

    const [refused] = outage.posts
    const [accepted] = recovered.posts
    expect(accepted.historical).toBe(true)
    expect(accepted.batch.map((e) => e.uuid)).toEqual(
      [created, opened, claimed].map((id) => paylinkEventUuid(PEPPER, id)),
    )
    // Identical on every send: what PostHog deduplicates on.
    const identity = (e: Sent) => [e.uuid, e.event, e.distinct_id, e.timestamp]
    expect(accepted.batch.map(identity)).toEqual(refused.batch.map(identity))
    expect(accepted.batch.map((e) => e.properties.amount_bucket)).toEqual(["<50", "unknown", "<50"])
    expect(accepted.batch.map((e) => e.properties.stage)).toEqual([
      "created",
      "link_opened",
      "claimed",
    ])
    expect(accepted.batch[2].properties.time_to_claim).toBe("<1w")
    // A later run has nothing left to send.
    expect(await forwardPaylinkEvents(pool, recovered.forwarder, PEPPER)).toBe(0)
    expect(recovered.posts).toHaveLength(1)
  })

  it("waits for a row still inside the delay, and every row behind it", async () => {
    const old = await insert("created", "pid-b", "2 days")
    await insert("created", "pid-c", "1 hour")
    await insert("created", "pid-d", "3 days")

    const { posts, forwarder } = capture()
    expect(await forwardPaylinkEvents(pool, forwarder, PEPPER)).toBe(1)
    expect(posts[0].batch.map((e) => e.uuid)).toEqual([paylinkEventUuid(PEPPER, old)])
    expect((await cursorRow()).cursor).toBe(old)
  })

  it("lets only one replica send while another holds the job", async () => {
    await insert("created", "pid-e", "2 days")
    const holder = await pool.connect()
    try {
      await holder.query(`SELECT pg_advisory_lock(hashtext('posthog_paylink_forward'))`)
      const { posts, forwarder } = capture()
      expect(await forwardPaylinkEvents(pool, forwarder, PEPPER)).toBe(0)
      expect(posts).toHaveLength(0)
    } finally {
      await holder.query(`SELECT pg_advisory_unlock(hashtext('posthog_paylink_forward'))`)
      holder.release()
    }
    const { forwarder } = capture()
    expect(await forwardPaylinkEvents(pool, forwarder, PEPPER)).toBe(1)
  })

  it("releases its lock after each run", async () => {
    await insert("created", "pid-f", "2 days")
    await forwardPaylinkEvents(pool, capture([new Response("", { status: 500 })]).forwarder, PEPPER)
    const other = await pool.connect()
    try {
      const { rows } = await other.query(
        `SELECT pg_try_advisory_lock(hashtext('posthog_paylink_forward')) AS locked`,
      )
      expect(rows).toEqual([{ locked: true }])
      await other.query(`SELECT pg_advisory_unlock(hashtext('posthog_paylink_forward'))`)
    } finally {
      other.release()
    }
  })
})
