/**
 * A stored report keeps no time finer than the UTC hour it arrived in, in any time column of its row
 * or through the read view, and no user agent. Migration 023a does the same to the rows earlier
 * builds stored. A report's context names the step of the action_failed event its device sent
 * seconds before, so an exact time would join the report to that device's analytics id.
 */
import express from "express"
import pg from "pg"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createErrorReportsRouter } from "../../src/routes/errorReports.js"
import {
  createReportDatabase,
  dropDatabase,
  migrationQueries,
  testDatabaseUrl,
} from "../support/provisioner.js"

const HOUR_S = 3600
const database = `zkmoney_api_report_hour_${process.pid}`
let pool: pg.Pool
let server: Server
let url: string

beforeAll(async () => {
  const disposable = process.env.ZKMONEY_API_TEST_DATABASE_URL
  if (!disposable || process.env.DATABASE_URL !== disposable) {
    throw new Error("Only the disposable globalSetup database is allowed")
  }
  await createReportDatabase(database)
  pool = new pg.Pool({ connectionString: testDatabaseUrl(database) })
  await pool.query("INSERT INTO cloud_console_policy (report_environment) VALUES ('staging')")
  const app = express()
  app.use(express.json())
  app.use("/error-reports", createErrorReportsRouter(pool, "staging", [], null))
  server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(() => pool.query("TRUNCATE error_reports RESTART IDENTITY"))
afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  await pool?.end()
  await dropDatabase(database)
})

/** Seconds since the epoch, exact to the microsecond, of each time `select` returns. */
async function epochs(select: string): Promise<number[]> {
  const { rows } = await pool.query<{ epoch: string | null }>(select)
  return rows.flatMap(({ epoch }) => (epoch === null ? [] : [Number(epoch)]))
}

describe("POST /error-reports on Postgres", () => {
  it("keeps only the arrival hour, in every time column and in the read view, and no user agent", async () => {
    const before = Date.now() / 1000
    const res = await fetch(`${url}/error-reports`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64)",
      },
      body: JSON.stringify({
        title: "Unexpected error",
        message: "Account not found",
        context: "deposit:send",
        session_id: "report-scoped-id",
        platform: "web",
      }),
    })
    expect(res.status).toBe(204)
    const after = Date.now() / 1000

    const { rows: columns } = await pool.query<{ name: string }>(
      `SELECT column_name AS name FROM information_schema.columns
        WHERE table_name = 'error_reports' AND data_type LIKE 'timestamp%'`,
    )
    expect(columns.map(({ name }) => name)).toContain("created_at")
    const stored = await Promise.all(
      columns.map(({ name }) =>
        epochs(`SELECT extract(epoch FROM ${name})::text AS epoch FROM error_reports`),
      ),
    )
    const viewed = await epochs(
      "SELECT extract(epoch FROM created_at)::text AS epoch FROM cloud_console_error_reports",
    )
    expect(viewed).toHaveLength(1)
    for (const time of [...stored.flat(), ...viewed]) {
      expect(time % HOUR_S).toBe(0)
      expect(time).toBeGreaterThan(before - HOUR_S)
      expect(time).toBeLessThanOrEqual(after)
    }
    expect((await pool.query("SELECT user_agent FROM error_reports")).rows).toEqual([
      { user_agent: null },
    ])
  })

  it("cuts what rows an earlier build stored to the same, except an unclassified row", async () => {
    const exact = "'2026-08-03T10:47:12.345678Z'"
    const snapshot = (takenAt: string) =>
      `'{"reference":"ABCD-2345","takenAt":"${takenAt}","device":{"userAgent":"Mozilla/5.0","maxTouchPoints":5}}'`
    await pool.query(
      `INSERT INTO error_reports
         (title, message, report_environment, created_at, posthog_next_attempt_at,
          posthog_lease_until, posthog_delivered_at, user_agent, diagnostics)
       VALUES ('classified', 'x', 'staging', ${exact}, ${exact}, '2026-08-03T10:52:00Z', ${exact},
               'Mozilla/5.0', ${snapshot("2026-08-03T10:47:12.345Z")}),
              ('unparsed', 'x', 'staging', '2026-08-03T10:00:00Z', '2026-08-03T10:00:00Z', NULL, NULL,
               NULL, ${snapshot("yesterday")}),
              ('agent only', 'x', 'staging', '2026-08-03T10:00:00Z', '2026-08-03T10:00:00Z', NULL, NULL,
               NULL, ${snapshot("2026-08-03T10:00:00.000Z")}),
              ('odd shapes', 'x', 'staging', ${exact}, ${exact}, NULL, NULL,
               NULL, '{"takenAt":"2026-08-03T10:47Z","device":["userAgent"]}'),
              ('not an object', 'x', 'staging', ${exact}, ${exact}, NULL, NULL, NULL, '[1]'),
              ('legacy', 'x', NULL, ${exact}, ${exact}, NULL, NULL,
               'Mozilla/5.0', ${snapshot("2026-08-03T10:47:12.345Z")})`,
    )
    const legacy = "SELECT row_to_json(r)::text AS row FROM error_reports r WHERE title = 'legacy'"
    const before = (await pool.query(legacy)).rows
    for (let pass = 0; pass < 2; pass++) {
      for (const query of migrationQueries()) await pool.query(query)
    }

    const times = await Promise.all(
      ["created_at", "posthog_next_attempt_at", "posthog_lease_until", "posthog_delivered_at"].map(
        (name) =>
          epochs(
            `SELECT extract(epoch FROM ${name})::text AS epoch FROM error_reports WHERE title = 'classified'`,
          ),
      ),
    )
    expect(times).toEqual(Array(4).fill([Date.parse("2026-08-03T10:00:00Z") / 1000]))
    const { rows } = await pool.query(
      "SELECT title, user_agent, diagnostics FROM error_reports WHERE title <> 'legacy' ORDER BY id",
    )
    expect(rows).toEqual([
      {
        title: "classified",
        user_agent: null,
        diagnostics: {
          reference: "ABCD-2345",
          takenAt: "2026-08-03T10:00:00.000Z",
          device: { maxTouchPoints: 5 },
        },
      },
      {
        title: "unparsed",
        user_agent: null,
        diagnostics: { reference: "ABCD-2345", device: { maxTouchPoints: 5 } },
      },
      {
        title: "agent only",
        user_agent: null,
        diagnostics: {
          reference: "ABCD-2345",
          takenAt: "2026-08-03T10:00:00.000Z",
          device: { maxTouchPoints: 5 },
        },
      },
      {
        title: "odd shapes",
        user_agent: null,
        diagnostics: { takenAt: "2026-08-03T10:00:00.000Z", device: ["userAgent"] },
      },
      { title: "not an object", user_agent: null, diagnostics: [1] },
    ])
    expect((await pool.query(legacy)).rows).toEqual(before)
  })

  it("replays the default change without locking the table, and the row rewrite without blocking inserts", async () => {
    const defaults = migrationQueries("023_error_report_hour.sql").at(-1)!
    const rows = migrationQueries("023a_error_report_hour_rows.sql").at(-1)!
    const client = await pool.connect()
    try {
      const locks = async (query: string) => {
        await client.query("BEGIN")
        await client.query(query)
        const { rows: held } = await client.query<{ mode: string }>(
          "SELECT mode FROM pg_locks WHERE relation = 'error_reports'::regclass AND pid = pg_backend_pid()",
        )
        await client.query("ROLLBACK")
        return held.map(({ mode }) => mode)
      }
      expect(await locks(defaults)).toEqual([])
      expect(await locks(rows)).toEqual(["RowExclusiveLock"])
    } finally {
      client.release()
    }
  })
})
