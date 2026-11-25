/**
 * Bug report status end to end on real PostgreSQL: the app stores a bug report's id and nothing
 * else, the wallet reads its status, CI marks it fixed with BUG_REPORTS_KEY, marking twice changes
 * nothing, and an API never marks the other network's ids.
 */
import express from "express"
import pg from "pg"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp } from "../../app.js"
import { createReportDatabase, sql, testDatabaseUrl } from "../support/provisioner.js"

const database = `zkmoney_api_bug_reports_${process.pid}`
const metricsKey = "local-bug-report-ingest-key-".repeat(2)
const bugReportsKey = "local-bug-reports-ci-key-".repeat(2)
let pool: pg.Pool

const listen = async (app: express.Express) => {
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()))

const mainnetId = "bug-mainnet-" + "a".repeat(24)
const stagingId = "bug-staging-" + "b".repeat(24)
let viewer = 0

/** The app for a tier, with a stub Mailgun that answers mailStatus and keeps each email's text. */
async function start(tier: "staging" | "prod", { mailStatus = 200, key = bugReportsKey } = {}) {
  const mails: string[] = []
  const mailgun = express()
  mailgun.use(express.urlencoded({ extended: false }))
  mailgun.post("/v3/:domain/messages", (req, res) => {
    mails.push(req.body.text)
    res.status(mailStatus).json({})
  })
  const stub = await listen(mailgun)
  vi.stubEnv("DATABASE_URL", testDatabaseUrl(database))
  vi.stubEnv("OBSIDION_TIER", tier)
  vi.stubEnv("METRICS_KEY", metricsKey)
  vi.stubEnv("ANALYTICS_PEPPER", "local-analytics-pepper-".repeat(3))
  vi.stubEnv("MAILGUN_API_KEY", "local-mailgun-key")
  vi.stubEnv("MAILGUN_DOMAIN", "mail.test")
  vi.stubEnv("FEEDBACK_EMAIL_TO", "bugs@mail.test")
  vi.stubEnv("MAILGUN_API_BASE", stub.url)
  vi.stubEnv("BUG_REPORTS_KEY", key)
  const ingest = await createApp()
  const service = await listen(ingest.app)
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    fetch(`${service.url}/v1/usage/${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `192.0.2.${++viewer}`,
        ...headers,
      },
      body: JSON.stringify(body),
    })
  return {
    mails,
    report: async () => {
      const res = await post(
        "feedback",
        { kind: "bug", text: "Balance not updating" },
        {
          "x-metrics-key": metricsKey,
        },
      )
      return { status: res.status, body: res.status === 201 ? await res.json() : undefined }
    },
    status: async (ids: string[]) =>
      (await post("bug-reports/status", { ids }, { "x-metrics-key": metricsKey })).json(),
    fixed: (ids: string[], key = bugReportsKey) =>
      post("bug-reports/fixed", { ids }, { authorization: `Bearer ${key}` }),
    stop: async () => {
      await close(service.server)
      await ingest.shutdown()
      await close(stub.server)
    },
  }
}

const rows = async () =>
  (await pool.query("SELECT id, fixed_at FROM bug_reports ORDER BY created_at, id")).rows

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
  await sql("postgres", `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
})
beforeEach(() => pool.query("TRUNCATE bug_reports"))
afterEach(() => vi.unstubAllEnvs())

describe("bug report status", () => {
  it("stores only the id, emails it, and reports it fixed once CI marks it", async () => {
    const app = await start("staging")
    try {
      const report = await app.report()
      expect(report.status).toBe(201)
      const { id } = report.body as { id: string }
      expect(id).toMatch(/^bug-staging-[0-9a-f]{24}$/)
      expect(app.mails).toHaveLength(1)
      expect(app.mails[0]).toContain(`Bug report id: ${id}`)
      expect(await rows()).toEqual([{ id, fixed_at: null }])
      expect(await app.status([id])).toEqual({ fixed: [] })

      const marked = await app.fixed([id, stagingId])
      expect(marked.status).toBe(200)
      expect(await marked.json()).toEqual({ marked: 1 })
      const [{ fixed_at }] = await rows()
      expect(fixed_at).toBeInstanceOf(Date)
      expect(await app.status([id, stagingId])).toEqual({
        fixed: [{ id, fixed_at: fixed_at.toISOString() }],
      })

      expect(await (await app.fixed([id])).json()).toEqual({ marked: 0 })
      expect(await rows()).toEqual([{ id, fixed_at }])
    } finally {
      await app.stop()
    }
  })

  it.each([
    ["staging", stagingId, mainnetId],
    ["prod", mainnetId, stagingId],
  ] as const)("on %s, never marks the other network's ids", async (tier, own, other) => {
    await pool.query("INSERT INTO bug_reports (id) VALUES ($1), ($2)", [own, other])
    const app = await start(tier)
    try {
      expect(await (await app.fixed([other])).json()).toEqual({ marked: 0 })
      expect(await (await app.fixed([own, other])).json()).toEqual({ marked: 1 })
      const fixed = Object.fromEntries((await rows()).map((r) => [r.id, r.fixed_at !== null]))
      expect(fixed).toEqual({ [own]: true, [other]: false })
      expect((await app.status([own, other])).fixed.map((f: { id: string }) => f.id)).toEqual([own])
    } finally {
      await app.stop()
    }
  })

  it("keeps no id for a report whose email failed", async () => {
    const app = await start("staging", { mailStatus: 500 })
    try {
      expect((await app.report()).status).toBe(502)
      expect(await rows()).toEqual([])
    } finally {
      await app.stop()
    }
  })

  it("refuses /fixed without BUG_REPORTS_KEY, or with the wrong one", async () => {
    await pool.query("INSERT INTO bug_reports (id) VALUES ($1)", [stagingId])
    const unkeyed = await start("staging", { key: "REPLACE" })
    try {
      expect((await unkeyed.fixed([stagingId])).status).toBe(503)
      expect((await unkeyed.fixed([stagingId], "REPLACE")).status).toBe(503)
    } finally {
      await unkeyed.stop()
    }
    const keyed = await start("staging")
    try {
      expect((await keyed.fixed([stagingId], metricsKey)).status).toBe(401)
    } finally {
      await keyed.stop()
    }
    expect(await rows()).toEqual([{ id: stagingId, fixed_at: null }])
  })

  it("holds three columns and is closed to the reporting role", async () => {
    const { rows: columns } = await pool.query(
      `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'bug_reports' ORDER BY column_name`,
    )
    expect(columns.map((c) => c.column_name)).toEqual(["created_at", "fixed_at", "id"])
    const client = await pool.connect()
    try {
      await client.query("SET ROLE zkmoney_reporting")
      await expect(client.query("SELECT * FROM bug_reports LIMIT 1")).rejects.toMatchObject({
        code: "42501",
      })
    } finally {
      await client.query("RESET ROLE")
      client.release()
    }
  })
})
