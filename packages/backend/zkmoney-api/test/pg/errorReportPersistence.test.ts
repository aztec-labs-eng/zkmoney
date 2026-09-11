import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import express from "express"
import pg from "pg"
import { readFileSync, readdirSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { createApp } from "../../app.js"

let pool: pg.Pool
const metricsKey = "local-ingest-key-".repeat(4)

beforeAll(() => {
  if (process.env.DATABASE_URL !== "postgres://postgres:postgres@localhost:5436/zkmoney_api_test") {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
})
afterAll(() => pool?.end())
beforeEach(async () => {
  await pool.query("TRUNCATE error_reports, events, paylink_events RESTART IDENTITY")
  await pool.query("UPDATE posthog_paylink_cursor SET last_forwarded_id = 0")
})
afterEach(() => vi.unstubAllEnvs())

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()))
const listen = async (app: express.Express) => {
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

describe("error report persistence without PostHog export", () => {
  it.each([
    ["staging", "staging"],
    ["prod", "production"],
  ])(
    "keeps reports inert in %s while usage and delayed paylink exports run",
    async (tier, environment) => {
      const captures: {
        api_key: string
        batch: { event: string; properties: Record<string, unknown> }[]
      }[] = []
      const captureApp = express()
      captureApp.use(express.json())
      captureApp.post("/batch/", (req, res) => {
        captures.push(req.body)
        res.json({ status: "Ok" })
      })
      const stub = await listen(captureApp)
      vi.stubEnv("OBSIDION_TIER", tier)
      vi.stubEnv("METRICS_KEY", metricsKey)
      vi.stubEnv("ANALYTICS_PEPPER", "local-analytics-pepper-".repeat(3))
      vi.stubEnv("POSTHOG_PAYLINK_PEPPER", "local-posthog-pepper-".repeat(3))
      vi.stubEnv("POSTHOG_STAGING_API_KEY", "local-staging-capture-key")
      vi.stubEnv("POSTHOG_PRODUCTION_API_KEY", "local-production-capture-key")
      vi.stubEnv("POSTHOG_STAGING_HOST", stub.url)
      vi.stubEnv("POSTHOG_PRODUCTION_HOST", stub.url)
      await pool.query(
        `INSERT INTO error_reports (title, message, report_environment)
       VALUES ('Retained report', 'private retained diagnostics', $1)`,
        [environment],
      )
      await pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
       VALUES ('private-paylink-pid', 'created', 'direct', '<5', date_trunc('hour', now() - interval '3 days')),
              ('recent-paylink-pid', 'created', 'direct', '<5', date_trunc('hour', now()))`,
      )
      const ingest = await createApp()
      const service = await listen(ingest.app)
      try {
        const post = (path: string, body: unknown) =>
          fetch(`${service.url}/v1/usage/${path}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-metrics-key": metricsKey,
              "user-agent": "report-test/1",
            },
            body: JSON.stringify(body),
          })
        expect(
          (
            await post("error-reports", {
              title: "Unexpected error",
              message: "Private diagnostics: alice@example.com",
              detail: "TypeError: private details",
              context: "deposit:send",
              session_id: "report-scoped-id",
              platform: "web",
              app_version: "a".repeat(40),
              report_environment: environment === "staging" ? "production" : "staging",
            })
          ).status,
        ).toBe(204)
        expect((await post("error-reports", { title: "Invalid", message: "" })).status).toBe(400)
        expect(
          (
            await post("events", {
              event: "onboarding_started",
              session_id: "analytics-scoped-id",
              platform: "web",
            })
          ).status,
        ).toBe(204)
      } finally {
        await close(service.server)
        await ingest.shutdown()
        await close(stub.server)
      }
      const rows = (await pool.query("SELECT * FROM error_reports ORDER BY id")).rows
      expect(rows).toHaveLength(2)
      expect(rows[1]).toMatchObject({
        message: "Private diagnostics: alice@example.com",
        detail: "TypeError: private details",
        context: "deposit:send",
        session_id: "report-scoped-id",
        platform: "web",
        app_version: "a".repeat(40),
        user_agent: "report-test/1",
        report_environment: environment,
      })
      for (const row of rows) {
        expect(row).toMatchObject({
          posthog_attempts: 0,
          posthog_payload: null,
          posthog_delivered_at: null,
        })
      }
      expect(captures.length).toBeGreaterThan(0)
      expect(captures.every((body) => body.api_key === `local-${environment}-capture-key`)).toBe(
        true,
      )
      const events = captures.flatMap((body) => body.batch)
      expect(events.map((event) => event.event).sort()).toEqual([
        "onboarding_started",
        "paylink_funnel",
      ])
      expect(events.every((event) => event.properties.metrics_environment === environment)).toBe(
        true,
      )
      expect(JSON.stringify(captures)).not.toContain("private")
      expect(JSON.stringify(captures)).not.toContain("report-scoped-id")
    },
  )

  it("preserves report data, classification and dormant delivery state across migration replays", async () => {
    await pool.query(
      `INSERT INTO error_reports (title, message, report_environment, posthog_attempts, posthog_payload)
       VALUES ('Legacy', 'unknown origin', NULL, 0, NULL),
              ('Staging', 'original diagnostics', 'staging', 2, '{"event":"error_reported"}'),
              ('Production', 'original production diagnostics', 'production', 0, NULL)`,
    )
    const before = (await pool.query("SELECT * FROM error_reports ORDER BY id")).rows
    const dir = new URL("../../src/db/migrations/", import.meta.url)
    const migrations = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort()
    for (let pass = 0; pass < 2; pass++) {
      for (const file of migrations) await pool.query(readFileSync(new URL(file, dir), "utf8"))
    }
    expect((await pool.query("SELECT * FROM error_reports ORDER BY id")).rows).toEqual(before)
  })
})
