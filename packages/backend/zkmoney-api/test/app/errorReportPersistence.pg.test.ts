/**
 * Error reports stay in Postgres. The real app runs with both capture keys set against its own
 * database: it stores reports, leaves delivery state from earlier builds untouched, and still
 * exports usage and delayed paylink events. migrationRunner.test.ts covers fresh installs, the
 * upgrade of default-state rows and the invalid-index stop; this file covers replay over rows that
 * carry delivery state.
 */
import express from "express"
import pg from "pg"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp } from "../../app.js"
import {
  createReportDatabase,
  dropDatabase,
  migrationQueries,
  testDatabaseUrl,
} from "../support/provisioner.js"

const database = `zkmoney_api_persistence_${process.pid}`
const metricsKey = "local-persistence-ingest-key-".repeat(2)
const captureKeys = {
  staging: "local-staging-capture-key",
  production: "local-production-capture-key",
}
const env = {
  device_class: "laptop",
  os: "macos",
  os_major: 15,
  browser: "chrome",
  browser_major: 140,
  provider: "icloud_keychain",
}
let pool: pg.Pool

const listen = async (app: express.Express) => {
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()))
const rowsAsJson = async (where = "true") =>
  (await pool.query(`SELECT row_to_json(r) AS row FROM error_reports r WHERE ${where} ORDER BY id`))
    .rows

beforeAll(async () => {
  const disposable = process.env.ZKMONEY_API_TEST_DATABASE_URL
  if (!disposable || process.env.DATABASE_URL !== disposable) {
    throw new Error("Only the disposable globalSetup database is allowed")
  }
  await createReportDatabase(database)
  pool = new pg.Pool({ connectionString: testDatabaseUrl(database) })
})
afterAll(async () => {
  await pool?.end()
  await dropDatabase(database)
})
beforeEach(async () => {
  await pool.query("TRUNCATE error_reports, events, paylink_events RESTART IDENTITY")
  await pool.query("UPDATE posthog_paylink_cursor SET last_forwarded_id = 0")
})
afterEach(() => vi.unstubAllEnvs())

describe("error reports without a PostHog export", () => {
  it.each([
    ["staging", "staging", "192.0.2.21"],
    ["prod", "production", "192.0.2.22"],
  ] as const)(
    "stores %s reports and leaves delivery state alone while usage and paylink exports run",
    async (tier, environment, viewer) => {
      const other = environment === "staging" ? "production" : "staging"
      // A build that runs the report export worker claims the pending row on its first run, which
      // starts with the app.
      await pool.query(
        `INSERT INTO error_reports
           (title, message, report_environment, posthog_next_attempt_at)
         VALUES ('Pending', 'undelivered private diagnostics', $1, now() - interval '1 minute')`,
        [environment],
      )
      await pool.query(
        `INSERT INTO error_reports
           (title, message, report_environment, posthog_attempts, posthog_payload, posthog_delivered_at)
         VALUES ('Delivered', 'delivered private diagnostics', $1, 1,
                 '{"event":"error_reported"}', now() - interval '1 day')`,
        [environment],
      )
      // Older than the paylink export delay, so the paylink job exports it on its first run.
      await pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
         VALUES ('fixture-paylink-pid', 'created', 'direct', '<5',
                 date_trunc('hour', now() - interval '3 days'))`,
      )
      const seeded = await rowsAsJson()

      const captures: { api_key: string; batch: { event: string; properties: object }[] }[] = []
      const capture = express()
      capture.use(express.json({ limit: "1mb" }))
      capture.post("/batch/", (req, res) => {
        captures.push(req.body)
        res.json({ status: "Ok" })
      })
      const stub = await listen(capture)
      vi.stubEnv("DATABASE_URL", testDatabaseUrl(database))
      vi.stubEnv("OBSIDION_TIER", tier)
      vi.stubEnv("METRICS_KEY", metricsKey)
      vi.stubEnv("ANALYTICS_PEPPER", "local-analytics-pepper-".repeat(3))
      vi.stubEnv("POSTHOG_PAYLINK_PEPPER", "local-posthog-pepper-".repeat(3))
      vi.stubEnv("POSTHOG_STAGING_API_KEY", captureKeys.staging)
      vi.stubEnv("POSTHOG_PRODUCTION_API_KEY", captureKeys.production)
      vi.stubEnv("POSTHOG_STAGING_HOST", stub.url)
      vi.stubEnv("POSTHOG_PRODUCTION_HOST", stub.url)
      const ingest = await createApp()
      const service = await listen(ingest.app)
      const post = (path: string, body: unknown) =>
        fetch(`${service.url}/v1/usage/${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-metrics-key": metricsKey,
            "x-forwarded-for": viewer,
            "user-agent": "report-test/1",
          },
          body: JSON.stringify(body),
        })
      try {
        const web = await post("error-reports", {
          title: "Unexpected error",
          message: "Private diagnostics: alice@example.com",
          detail: "TypeError: private details",
          context: "deposit:send",
          session_id: "report-scoped-id",
          platform: "web",
          app_version: "a".repeat(40),
          env,
          report_environment: other,
        })
        expect(web.status).toBe(204)
        const campaign = await post("error-reports", {
          title: "Reserve failed",
          message: "Reserve proxy refused bob@example.com",
          context: "campaign:reserve",
          session_id: "campaign-report-id",
          platform: "campaign-web",
          app_version: "1",
        })
        expect(campaign.status).toBe(204)
        expect((await post("error-reports", { title: "Invalid", message: "" })).status).toBe(400)
        const usage = await post("events", {
          event: "onboarding_started",
          session_id: "analytics-scoped-id",
          platform: "web",
        })
        expect(usage.status).toBe(204)
      } finally {
        await close(service.server)
        await ingest.shutdown()
        await close(stub.server)
      }

      expect(await rowsAsJson("id <= 2")).toEqual(seeded)
      const stored = (await pool.query("SELECT * FROM error_reports WHERE id > 2 ORDER BY id")).rows
      expect(stored).toHaveLength(2)
      expect(stored[0]).toMatchObject({
        message: "Private diagnostics: alice@example.com",
        detail: "TypeError: private details",
        context: "deposit:send",
        session_id: "report-scoped-id",
        platform: "web",
        app_version: "a".repeat(40),
        user_agent: null,
        report_environment: environment,
        env,
      })
      expect(stored[1]).toMatchObject({
        platform: "campaign-web",
        app_version: "1",
        context: "campaign:reserve",
        report_environment: environment,
        env: null,
      })
      for (const row of stored) {
        expect(row).toMatchObject({
          posthog_attempts: 0,
          posthog_payload: null,
          posthog_delivered_at: null,
          posthog_lease_token: null,
        })
      }

      // The onboarding event waits for the hourly job (posthog/passkeyForward.ts): kept at its hour
      // with no platform, it leaves only once that hour has closed.
      const onboarding = await pool.query(
        `SELECT platform, created_at = date_trunc('hour', created_at) AS on_hour
           FROM events WHERE event = 'onboarding_started'`,
      )
      expect(onboarding.rows).toEqual([{ platform: null, on_hour: true }])
      const events = captures.flatMap((body) => body.batch)
      expect(events.map((event) => event.event).sort()).toEqual(["paylink_funnel"])
      expect(captures.every((body) => body.api_key === captureKeys[environment])).toBe(true)
      for (const event of events) {
        expect(event.properties).toMatchObject({ metrics_environment: environment })
      }
      const sent = JSON.stringify(captures)
      for (const text of ["private", "example.com", "report-scoped-id", "campaign-report-id"]) {
        expect(sent).not.toContain(text)
      }
    },
  )
})

describe("migration replay", () => {
  it("keeps delivery state written by earlier builds", async () => {
    // Times are on the hour, as 023a leaves every classified row (errorReportHour.pg.test.ts).
    await pool.query(
      `INSERT INTO error_reports
         (title, message, report_environment, created_at, posthog_payload, posthog_historical,
          posthog_attempts, posthog_next_attempt_at, posthog_lease_token, posthog_lease_until,
          posthog_delivered_at, posthog_last_error)
       VALUES
         ('Delivered', 'x', 'staging', '2026-08-01T10:00:00Z',
          '{"event":"error_reported","properties":{"export_version":2}}', false, 2,
          '2026-08-01T10:00:00Z', NULL, NULL, '2026-08-01T10:00:00Z', NULL),
         ('Historical', 'x', 'production', '2026-08-03T08:00:00Z', '{"event":"error_reported"}',
          true, 7, '2026-08-03T11:00:00Z', gen_random_uuid(), '2026-08-03T09:00:00Z', NULL,
          'http_error')`,
    )
    const before = await rowsAsJson()
    for (let pass = 0; pass < 2; pass++) {
      for (const sql of migrationQueries()) await pool.query(sql)
    }
    expect(await rowsAsJson()).toEqual(before)
  })
})
