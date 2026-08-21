/**
 * Pins the paylink reporting views' privacy algorithm on real PostgreSQL: the open→claim floored
 * lower bound (007), the funnel view's link_opened exclusion (006), the stage CHECK replay, and
 * the zkmoney_reporting grant surface. globalSetup applied every migration twice already.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import pg from "pg"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
afterAll(() => pool.end())

// A Monday, so the week's rows land in one ISO bucket.
const OPEN_TS = "2026-01-05T10:00:00Z"
const CLAIM_TS = "2026-01-05T11:00:00Z"

/** n opens at OPEN_TS; the first `claimed` of them claimed at `claimTs`. */
async function seed(opened: number, claimed: number, claimTs = CLAIM_TS) {
  for (let i = 0; i < opened; i++) {
    await pool.query(
      `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
       VALUES ($1, 'link_opened', 'direct', '<50', $2)`,
      [`pid${i}`, OPEN_TS],
    )
    if (i < claimed) {
      await pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
         VALUES ($1, 'claimed', 'direct', '<50', $2)`,
        [`pid${i}`, claimTs],
      )
    }
  }
}

async function openToClaimRow(): Promise<{ opened: number; claimed: number | null; claimed_is_floor: boolean | null } | undefined> {
  const { rows } = await pool.query(
    `SELECT opened::int, claimed::int, claimed_is_floor FROM paylink_open_to_claim_weekly WHERE flavor = 'direct'`,
  )
  expect(rows.length).toBeLessThanOrEqual(1)
  return rows[0]
}

beforeEach(async () => {
  await pool.query("TRUNCATE paylink_events RESTART IDENTITY")
})

describe("open→claim k=5 regimes", () => {
  it("suppresses the whole row under 5 opens", async () => {
    await seed(4, 4)
    expect(await openToClaimRow()).toBeUndefined()
  })

  it("publishes an exact zero when nothing claimed", async () => {
    await seed(5, 0)
    expect(await openToClaimRow()).toEqual({ opened: 5, claimed: 0, claimed_is_floor: false })
  })

  it("nulls a sub-k claimed count", async () => {
    await seed(5, 1)
    expect(await openToClaimRow()).toEqual({ opened: 5, claimed: null, claimed_is_floor: null })
  })

  it("nulls when the floor itself would be sub-k (6 opened / 5 claimed)", async () => {
    await seed(6, 5)
    expect(await openToClaimRow()).toEqual({ opened: 6, claimed: null, claimed_is_floor: null })
  })

  it("publishes exactly when both cohorts clear k (10/5)", async () => {
    await seed(10, 5)
    expect(await openToClaimRow()).toEqual({ opened: 10, claimed: 5, claimed_is_floor: false })
  })

  it("floors the near-100% regime to opened − 5 (10/7 → 5)", async () => {
    await seed(10, 7)
    expect(await openToClaimRow()).toEqual({ opened: 10, claimed: 5, claimed_is_floor: true })
  })

  it("publishes a full claim exactly (10/10)", async () => {
    await seed(10, 10)
    expect(await openToClaimRow()).toEqual({ opened: 10, claimed: 10, claimed_is_floor: false })
  })

  it("ignores a claim recorded before the open, counts a same-hour claim", async () => {
    await seed(10, 5, "2026-01-05T09:00:00Z") // before the open hour: excluded
    expect(await openToClaimRow()).toEqual({ opened: 10, claimed: 0, claimed_is_floor: false })
    await pool.query("TRUNCATE paylink_events RESTART IDENTITY")
    await seed(10, 5, OPEN_TS) // same hour: after, by the ±1h convention
    expect(await openToClaimRow()).toEqual({ opened: 10, claimed: 5, claimed_is_floor: false })
  })
})

describe("funnel-view composition", () => {
  it("never releases a link_opened cell the open→claim suppression could be subtracted against", async () => {
    await seed(6, 5)
    const { rows } = await pool.query(
      `SELECT stage FROM paylink_funnel_weekly WHERE stage = 'link_opened'`,
    )
    expect(rows).toEqual([])
  })
})

describe("schema", () => {
  it("leaves the widened stage CHECK validated after replay", async () => {
    const { rows } = await pool.query(
      `SELECT convalidated FROM pg_constraint
       WHERE conname = 'paylink_events_stage_check' AND conrelid = 'paylink_events'::regclass`,
    )
    expect(rows).toEqual([{ convalidated: true }])
  })

  it("rejects stages outside the closed set", async () => {
    await expect(
      pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
         VALUES ('x', 'bogus', 'direct', '<50', $1)`,
        [OPEN_TS],
      ),
    ).rejects.toThrow(/paylink_events_stage_check/)
  })
})

describe("zkmoney_reporting surface", () => {
  it("reads the views but never the table or the deduped base", async () => {
    await seed(10, 7)
    const client = await pool.connect()
    try {
      await client.query("SET ROLE zkmoney_reporting")
      const { rows } = await client.query(
        `SELECT claimed::int, claimed_is_floor FROM paylink_open_to_claim_weekly`,
      )
      expect(rows).toEqual([{ claimed: 5, claimed_is_floor: true }])
      await client.query(`SELECT count(*) FROM paylink_funnel_weekly`)
      for (const relation of ["paylink_events", "paylink_events_deduped"]) {
        await expect(client.query(`SELECT * FROM ${relation} LIMIT 1`)).rejects.toMatchObject({
          code: "42501", // insufficient_privilege
        })
      }
    } finally {
      // The failed queries abort nothing (no transaction), but the role must reset before release.
      await client.query("RESET ROLE").catch(() => {})
      client.release()
    }
  })
})
