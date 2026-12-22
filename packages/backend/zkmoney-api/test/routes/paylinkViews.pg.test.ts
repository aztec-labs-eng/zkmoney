import { readFileSync, readdirSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import express from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import pg from "pg"

import { createPaylinkEventsRouter } from "../../src/routes/paylinkEvents.js"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
afterAll(() => pool.end())

const OPEN_TS = "2026-01-05T10:00:00Z"
const CLAIM_TS = "2026-01-05T11:00:00Z"

async function seed(opened: number, claimed: number, claimTs = CLAIM_TS) {
  for (let i = 0; i < opened; i++) {
    await pool.query(
      `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
       VALUES ($1, 'link_opened', 'direct', 'unknown', $2)`,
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

async function openToClaimRow(): Promise<{ opened: number; claimed: number } | undefined> {
  const { rows } = await pool.query(
    `SELECT opened::int, claimed::int FROM paylink_open_to_claim_weekly WHERE flavor = 'direct'`,
  )
  expect(rows.length).toBeLessThanOrEqual(1)
  return rows[0]
}

beforeEach(async () => {
  await pool.query("TRUNCATE paylink_events RESTART IDENTITY")
})

describe("open→claim k=5 floors", () => {
  it("suppresses the whole row under 5 opens", async () => {
    await seed(4, 4)
    expect(await openToClaimRow()).toBeUndefined()
  })

  it.each([
    [5, 0, 5, 0],
    [5, 1, 5, 0],
    [6, 5, 5, 5],
    [9, 9, 5, 5],
    [10, 5, 10, 5],
    [10, 7, 10, 5],
    [10, 10, 10, 10],
    [12, 9, 10, 5],
  ])("floors %i opened / %i claimed to %i / %i", async (o, c, oPub, cPub) => {
    await seed(o, c)
    expect(await openToClaimRow()).toEqual({ opened: oPub, claimed: cPub })
  })

  it("ignores a claim recorded before the open, counts a same-hour claim", async () => {
    await seed(10, 5, "2026-01-05T09:00:00Z")
    expect(await openToClaimRow()).toEqual({ opened: 10, claimed: 0 })
    await pool.query("TRUNCATE paylink_events RESTART IDENTITY")
    await seed(10, 5, OPEN_TS)
    expect(await openToClaimRow()).toEqual({ opened: 10, claimed: 5 })
  })
})

describe("cross-view recombination", () => {
  it("funnel view never releases a link_opened cell", async () => {
    await seed(6, 5)
    const { rows } = await pool.query(
      `SELECT stage FROM paylink_funnel_weekly WHERE stage = 'link_opened'`,
    )
    expect(rows).toEqual([])
  })

  it("the reporting role cannot certify a sub-5 complement from its whole view surface", async () => {
    await seed(6, 5)
    const client = await pool.connect()
    try {
      await client.query("SET ROLE zkmoney_reporting")
      const funnel = await client.query(
        `SELECT paylinks::int FROM paylink_funnel_weekly WHERE stage = 'claimed'`,
      )
      expect(funnel.rows).toEqual([{ paylinks: 5 }])
      const otc = await client.query(
        `SELECT opened::int, claimed::int FROM paylink_open_to_claim_weekly`,
      )
      expect(otc.rows).toEqual([{ opened: 5, claimed: 5 }])
      expect(otc.rows[0].opened - funnel.rows[0].paylinks).toBe(0)
    } finally {
      await client.query("RESET ROLE")
      client.release()
    }
  })

  it("no migration file defines the funnel view without the link_opened exclusion", () => {
    const migrationsDir = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../src/db/migrations",
    )
    for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"))) {
      const sql = readFileSync(resolve(migrationsDir, file), "utf-8")
      for (const match of sql.matchAll(
        /CREATE (?:OR REPLACE )?VIEW paylink_funnel_weekly[^;]*;/g,
      )) {
        expect(match[0], `${file} republishes link_opened through the funnel view`).toContain(
          "stage <> 'link_opened'",
        )
      }
    }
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

  it("leaves the widened amount CHECK validated after replay", async () => {
    const { rows } = await pool.query(
      `SELECT convalidated FROM pg_constraint
       WHERE conname = 'paylink_events_amount_bucket_check' AND conrelid = 'paylink_events'::regclass`,
    )
    expect(rows).toEqual([{ convalidated: true }])
  })

  it("rejects amount buckets outside the closed set", async () => {
    for (const bucket of ["any", "Unknown", "<1000"]) {
      await expect(
        pool.query(
          `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
           VALUES ('x', 'claimed', 'direct', $1, $2)`,
          [bucket, OPEN_TS],
        ),
        bucket,
      ).rejects.toThrow(/paylink_events_amount_bucket_check/)
    }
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

describe("route inserts", () => {
  it("stores what the wallet sends for an open, a claim and a refund of unknown amount", async () => {
    const app = express()
    app.use(express.json())
    app.use("/paylink-events", createPaylinkEventsRouter(pool, "route-pepper-0123456789abcdef0123"))
    const server = app.listen(0)
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/paylink-events`
      for (const stage of ["link_opened", "claimed", "refunded"]) {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            stage,
            flavor: "direct",
            amount_bucket: "unknown",
            paylink_ph: "c".repeat(64),
            app_version: "dev",
          }),
        })
        expect(res.status, stage).toBe(204)
      }
    } finally {
      await new Promise((r) => server.close(r))
    }
    const { rows } = await pool.query(`SELECT stage, amount_bucket FROM paylink_events ORDER BY id`)
    expect(rows).toEqual([
      { stage: "link_opened", amount_bucket: "unknown" },
      { stage: "claimed", amount_bucket: "unknown" },
      { stage: "refunded", amount_bucket: "unknown" },
    ])
  })
})

describe("conflicts view", () => {
  it("counts contradictory ranges for one link and stage, but not a range beside unknown", async () => {
    const insert = (pid: string, bucket: string) =>
      pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
         VALUES ($1, 'claimed', 'direct', $2, $3)`,
        [pid, bucket, CLAIM_TS],
      )
    await insert("ranges", "<50")
    await insert("ranges", "<100")
    await insert("unread", "<50")
    await insert("unread", "unknown")
    const { rows } = await pool.query(
      `SELECT conflicting_pid_stages::int AS n FROM paylink_conflicts_weekly`,
    )
    expect(rows).toEqual([{ n: 1 }])
  })
})

describe("zkmoney_reporting surface", () => {
  it("reads the views but never the table or the deduped base", async () => {
    await seed(10, 7)
    const client = await pool.connect()
    try {
      await client.query("SET ROLE zkmoney_reporting")
      const { rows } = await client.query(
        `SELECT opened::int, claimed::int FROM paylink_open_to_claim_weekly`,
      )
      expect(rows).toEqual([{ opened: 10, claimed: 5 }])
      await client.query(`SELECT count(*) FROM paylink_funnel_weekly`)
      for (const relation of ["paylink_events", "paylink_events_deduped"]) {
        await expect(client.query(`SELECT * FROM ${relation} LIMIT 1`)).rejects.toMatchObject({
          code: "42501",
        })
      }
    } finally {
      await client.query("RESET ROLE")
      client.release()
    }
  })
})
