import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import pg from "pg"
import express from "express"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { backfillErrorReports } from "../../src/posthog/errorReportBackfill.js"
import { ErrorReportForwarder } from "../../src/posthog/errorReportForward.js"
import { createErrorReportsRouter } from "../../src/routes/errorReports.js"

let pool: pg.Pool
const destination = {
  environment: "staging" as const,
  host: "https://posthog.invalid",
  apiKey: "staging-key",
}
const ack = () => new Response('{"status":"Ok"}', { status: 200 })
const insert = (environment: string | null = "staging") =>
  pool.query(
    `INSERT INTO error_reports (title, message, detail, report_environment, platform, context, app_version)
   VALUES ('Unexpected error', 'Failed to fetch alice@example.com', 'TypeError: private', $1, 'web', 'deposit:send', 'dev') RETURNING *`,
    [environment],
  )
const row = async () =>
  (await pool.query("SELECT * FROM error_reports ORDER BY id LIMIT 1")).rows[0]
const due = () =>
  pool.query("UPDATE error_reports SET posthog_next_attempt_at = now() - interval '1 second'")
const submit = async (body: unknown) => {
  const app = express()
  app.use(express.json())
  app.use("/error-reports", createErrorReportsRouter(pool, "staging"))
  let server: Server
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  try {
    return await fetch(
      `http://127.0.0.1:${(server!.address() as AddressInfo).port}/error-reports`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    )
  } finally {
    await new Promise<void>((resolve) => server!.close(() => resolve()))
  }
}

beforeAll(() => {
  const disposable = process.env.ZKMONEY_API_TEST_DATABASE_URL
  if (!disposable || process.env.DATABASE_URL !== disposable) {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
})
afterAll(() => pool?.end())
beforeEach(() => pool.query("TRUNCATE error_reports RESTART IDENTITY"))

describe("durable error report forwarding", () => {
  it("persists a real HTTP submission during an outage, then retries after restart", async () => {
    const response = await submit({
      title: "Unexpected error",
      message: "alice timed out",
      report_environment: "production",
    })
    expect(response.status).toBe(204)
    expect(
      await new ErrorReportForwarder(
        pool,
        destination,
        vi.fn().mockRejectedValue(new Error("offline")),
      ).runOnce(),
    ).toBe(0)
    expect(await row()).toMatchObject({
      message: "alice timed out",
      posthog_delivered_at: null,
      report_environment: "staging",
      posthog_attempts: 1,
      posthog_last_error: "network_or_timeout",
    })
    const frozen = (await row()).posthog_payload
    await due()
    const send = vi.fn<typeof fetch>(async () => ack())
    expect(await new ErrorReportForwarder(pool, destination, send).runOnce()).toBe(1)
    const body = JSON.parse(send.mock.calls[0][1]!.body as string)
    expect(body.batch).toEqual([frozen])
    expect(body.api_key).toBe("staging-key")
    expect((await row()).posthog_delivered_at).toBeInstanceOf(Date)
    expect((await row()).posthog_attempts).toBe(2)
  })
  it.each([1, "Ok"])("acknowledges capture status %s", async (status) => {
    await insert()
    const send = vi.fn(async () => new Response(JSON.stringify({ status }), { status: 200 }))
    const job = new ErrorReportForwarder(pool, destination, send)
    expect(await job.runOnce()).toBe(1)
    expect((await row()).posthog_delivered_at).toBeInstanceOf(Date)
    expect((await row()).posthog_last_error).toBeNull()
    expect(await job.runOnce()).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
  })
  it.each([
    [200, '{"status":"1"}'],
    [200, '{"status":"NoContent"}'],
    [500, '{"status":1}'],
    [429, '{"status":1}'],
    [200, '{"status":0}'],
    [200, "{}"],
    [200, "bad json"],
  ] as const)("does not mark delivered on status %s and body %s", async (status, body) => {
    await insert()
    const send = vi.fn(async () => new Response(body, { status }))
    const job = new ErrorReportForwarder(pool, destination, send)
    expect(await job.runOnce()).toBe(0)
    expect((await row()).posthog_delivered_at).toBeNull()
    expect((await row()).posthog_lease_token).toBeNull()
    await job.runOnce()
    expect(send).toHaveBeenCalledTimes(1)
  })
  it("prioritizes live reports over a full historical backlog and sends separate batches", async () => {
    for (let i = 0; i < 50; i++) await insert()
    await pool.query(
      "UPDATE error_reports SET posthog_historical = true, posthog_next_attempt_at = now() - interval '1 day'",
    )
    const live = (await insert()).rows[0]
    const send = vi.fn<typeof fetch>(async () => ack())
    expect(await new ErrorReportForwarder(pool, destination, send).runOnce()).toBe(50)
    const bodies = send.mock.calls.map((call) => JSON.parse(call[1]!.body as string))
    expect(bodies).toHaveLength(2)
    expect(bodies[0].historical_migration).toBe(false)
    expect(bodies[0].batch.map((event: any) => event.uuid)).toEqual([live.posthog_uuid])
    expect(bodies[1].historical_migration).toBe(true)
    expect(bodies[1].batch).toHaveLength(49)
    expect(bodies[1].batch.some((event: any) => event.uuid === live.posthog_uuid)).toBe(false)
  })
  it.each([false, true])(
    "keeps batch acknowledgements independent when historical=%s fails",
    async (failedKind) => {
      await insert()
      await pool.query("UPDATE error_reports SET posthog_historical = true")
      await insert()
      const send = vi.fn<typeof fetch>(async (_url, init) =>
        JSON.parse(init!.body as string).historical_migration === failedKind
          ? new Response("unavailable", { status: 503 })
          : ack(),
      )
      expect(await new ErrorReportForwarder(pool, destination, send).runOnce()).toBe(1)
      const { rows } = await pool.query("SELECT * FROM error_reports ORDER BY id")
      for (const report of rows) {
        expect(report.posthog_delivered_at !== null).toBe(report.posthog_historical !== failedKind)
        expect(report.posthog_last_error).toBe(
          report.posthog_historical === failedKind ? "http_error" : null,
        )
        expect(report.posthog_lease_token).toBeNull()
      }
    },
  )
  it("allows shutdown to continue when the active database operation fails", async () => {
    let fail!: (error: Error) => void
    const connect = vi.spyOn(pool, "connect").mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        }) as any,
    )
    try {
      const job = new ErrorReportForwarder(pool, destination)
      const active = job.runOnce()
      const stopped = job.stop()
      fail(new Error("database unavailable"))
      await expect(active).rejects.toThrow("database unavailable")
      await expect(stopped).resolves.toBeUndefined()
    } finally {
      connect.mockRestore()
    }
  })
  it("reuses event identity after an accepted request loses its acknowledgement", async () => {
    await insert()
    const requests: any[] = []
    const send: typeof fetch = async (_url, init) => {
      requests.push(JSON.parse(init!.body as string))
      if (requests.length === 1) throw new Error("response lost after ingestion")
      return ack()
    }
    await new ErrorReportForwarder(pool, destination, send).runOnce()
    await due()
    await new ErrorReportForwarder(pool, destination, send).runOnce()
    expect(requests[0].batch).toEqual(requests[1].batch)
    const keys = new Set(
      requests.flatMap((r) =>
        r.batch.map((e: any) => JSON.stringify([e.uuid, e.event, e.timestamp, e.distinct_id])),
      ),
    )
    expect(keys.size).toBe(1)
  })
  it("recovers an expired lease and keeps the original sanitized payload", async () => {
    await insert()
    const send = vi.fn(async () => ack())
    const job = new ErrorReportForwarder(pool, destination, send)
    const query = vi.spyOn(pool, "query")
    query.mockRejectedValueOnce(new Error("lost connection before delivery state update"))
    await expect(job.runOnce()).rejects.toThrow()
    query.mockRestore()
    expect((await row()).posthog_delivered_at).toBeNull()
    const frozen = (await row()).posthog_payload
    await pool.query(
      "UPDATE error_reports SET posthog_lease_until = now() - interval '1 second', posthog_next_attempt_at = now(), message = 'changed'",
    )
    expect(await new ErrorReportForwarder(pool, destination, send).runOnce()).toBe(1)
    expect((await row()).posthog_payload).toEqual(frozen)
  })
  it("excludes other environments, unclassified legacy rows and expired reports", async () => {
    await insert("production")
    await insert(null)
    await insert()
    await pool.query(
      "UPDATE error_reports SET created_at = now() - interval '91 days' WHERE report_environment = 'staging'",
    )
    const staging = vi.fn(async () => ack())
    expect(await new ErrorReportForwarder(pool, destination, staging).runOnce()).toBe(0)
    expect(staging).not.toHaveBeenCalled()
    const production = vi.fn<typeof fetch>(async () => ack())
    expect(
      await new ErrorReportForwarder(
        pool,
        { ...destination, environment: "production", apiKey: "production-key" },
        production,
      ).runOnce(),
    ).toBe(1)
    const body = JSON.parse(production.mock.calls[0][1]!.body as string)
    expect(body.api_key).toBe("production-key")
    expect(body.batch[0].properties.metrics_environment).toBe("production")
  })
  it("leases prevent overlapping workers from sending the same reports", async () => {
    await insert()
    let release!: () => void
    let started!: () => void
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = vi.fn(async () => {
      started()
      await wait
      return ack()
    })
    const first = new ErrorReportForwarder(pool, destination, send)
    const pending = first.runOnce()
    expect(first.runOnce()).toBe(pending)
    await ready
    expect(await new ErrorReportForwarder(pool, destination, send).runOnce()).toBe(0)
    const stopped = first.stop()
    release()
    expect(await pending).toBe(1)
    await stopped
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe("error report env", () => {
  const env = {
    device_class: "laptop",
    os: "macos",
    os_major: 15,
    browser: "chrome",
    browser_major: 140,
    provider: "1password",
  }

  it("stores a valid env and forwards its families; an invalid env is stored null", async () => {
    expect((await submit({ title: "Unexpected error", message: "m", env })).status).toBe(204)
    expect(
      (await submit({ title: "Unexpected error", message: "m", env: { ...env, os_major: 15.5 } }))
        .status,
    ).toBe(204)
    const { rows } = await pool.query("SELECT env, posthog_uuid FROM error_reports ORDER BY id")
    expect(rows.map((stored) => stored.env)).toEqual([env, null])
    const send = vi.fn<typeof fetch>(async () => ack())
    expect(await new ErrorReportForwarder(pool, destination, send).runOnce()).toBe(2)
    const batch = JSON.parse(send.mock.calls[0][1]!.body as string).batch
    const [withEnv, withoutEnv] = rows.map(
      (stored) => batch.find((event: any) => event.uuid === stored.posthog_uuid).properties,
    )
    expect(withEnv).toMatchObject({
      export_version: 2,
      device_class: "laptop",
      os: "macos",
      browser: "chrome",
      provider: "1password",
    })
    expect(withEnv).not.toHaveProperty("os_major")
    expect(withEnv).not.toHaveProperty("browser_major")
    expect(withoutEnv.export_version).toBe(1)
    expect(withoutEnv).not.toHaveProperty("device_class")
  })

  it("forwards a payload frozen without env unchanged after env is set", async () => {
    await insert()
    const offline = vi.fn().mockRejectedValue(new Error("offline"))
    await new ErrorReportForwarder(pool, destination, offline).runOnce()
    const frozen = (await row()).posthog_payload
    expect(frozen.properties.export_version).toBe(1)
    await pool.query("UPDATE error_reports SET env = $1", [JSON.stringify(env)])
    await due()
    const send = vi.fn<typeof fetch>(async () => ack())
    expect(await new ErrorReportForwarder(pool, destination, send).runOnce()).toBe(1)
    expect(JSON.parse(send.mock.calls[0][1]!.body as string).batch).toEqual([frozen])
  })
})

describe("retained report backfill", () => {
  const options = () => ({
    environment: "staging" as const,
    from: new Date(Date.now() - 89 * 86400000).toISOString(),
    to: new Date(Date.now() + 1000).toISOString(),
    afterId: "0",
    limit: 2,
    classifyLegacy: false,
    apply: false,
  })

  it("previews without mutation, preserves unknown origins and pages within explicit bounds", async () => {
    await insert(null)
    await insert("production")
    await insert("staging")
    await insert("staging")
    const legacy = await row()
    expect(await backfillErrorReports(pool, options())).toMatchObject({
      scanned: 2,
      queued: 0,
      legacy: 0,
      nextAfterId: "4",
    })
    expect((await row()).report_environment).toBeNull()
    const applied = await backfillErrorReports(pool, {
      ...options(),
      classifyLegacy: true,
      apply: true,
    })
    expect(applied).toMatchObject({ scanned: 2, queued: 2, legacy: 1, nextAfterId: "3" })
    expect((await row()).posthog_uuid).toBe(legacy.posthog_uuid)
    expect((await row()).created_at).toEqual(legacy.created_at)
    expect(
      await backfillErrorReports(pool, { ...options(), classifyLegacy: true, apply: true }),
    ).toMatchObject({ queued: 0 })
    expect(
      await backfillErrorReports(pool, { ...options(), afterId: applied.nextAfterId, apply: true }),
    ).toMatchObject({ queued: 1, scanned: 1 })
    expect(
      (await pool.query("SELECT * FROM error_reports WHERE id = 2")).rows[0].report_environment,
    ).toBe("production")
  })

  it("uses the live transformation and UUID and does not requeue acknowledged events", async () => {
    await insert(null)
    const original = await row()
    await backfillErrorReports(pool, { ...options(), apply: true, classifyLegacy: true })
    const send = vi.fn<typeof fetch>(async () => ack())
    const worker = new ErrorReportForwarder(pool, destination, send)
    expect(await worker.runOnce()).toBe(1)
    const body = JSON.parse(send.mock.calls[0][1]!.body as string)
    expect(body.historical_migration).toBe(true)
    expect(body.batch[0].uuid).toBe(original.posthog_uuid)
    expect(body.batch[0].timestamp).toBe(original.created_at.toISOString())
    expect(body.batch[0].properties.error_category).toBe("network")
    expect(
      await backfillErrorReports(pool, { ...options(), apply: true, classifyLegacy: true }),
    ).toMatchObject({ queued: 0 })
    expect(await worker.runOnce()).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
