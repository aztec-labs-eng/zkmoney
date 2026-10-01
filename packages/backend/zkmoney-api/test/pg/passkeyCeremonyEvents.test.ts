import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import pg from "pg"
import express from "express"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { PosthogForwarder } from "../../src/posthog/forwarder.js"
import { forwardPasskeyEvents } from "../../src/posthog/passkeyForward.js"
import { createEventsRouter } from "../../src/routes/events.js"

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

let pool: pg.Pool

beforeAll(() => {
  const disposable = process.env.ZKMONEY_API_TEST_DATABASE_URL
  if (!disposable || process.env.DATABASE_URL !== disposable) {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  // A session zone off the hour: truncating in the session zone instead of UTC lands on :30.
  pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    options: "-c TimeZone=Asia/Kolkata",
  })
})
afterAll(() => pool?.end())
beforeEach(async () => {
  await pool.query("TRUNCATE events RESTART IDENTITY")
  await pool.query(
    `UPDATE posthog_passkey_cursor SET next_hour = '1970-01-01T00:00:00Z', last_id = 0,
       uuid_key = NULL, attempts = 0, last_error = NULL`,
  )
})

interface SentEvent {
  uuid?: string
  distinct_id: string
  timestamp?: string
  properties: Record<string, unknown>
}

describe("passkey_ceremony hour precision", () => {
  it("stores campaign and signup rows at one UTC hour and sends each closed hour whole", async () => {
    const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    const sha = "0123456789abcdef0123456789abcdef01234567"
    let clock = new Date("2026-09-16T10:59:59.900Z")
    let reply = '{"status":1}'
    const fetchFn = vi.fn(
      async (_url: string, _init: RequestInit) => new Response(reply, { status: 200 }),
    )
    const forwarder = new PosthogForwarder(
      {
        environment: "staging",
        apiKey: "phc_test",
        host: "https://ph.invalid",
        flushIntervalMs: 60_000,
        maxBatch: 100,
        maxQueue: 100,
      },
      fetchFn,
    )
    const sent = (): SentEvent[] =>
      fetchFn.mock.calls.flatMap(([, init]) => JSON.parse(init.body as string).batch)
    const app = express()
    app.use(express.json())
    app.use(
      "/events",
      createEventsRouter(pool, forwarder, () => clock),
    )
    let server!: Server
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve())
    })
    try {
      const post = (body: Record<string, unknown>) =>
        fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/events`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: "passkey_ceremony", ...body }),
        })
      const campaign = {
        platform: "campaign-web",
        app_version: "1",
        props: { ceremony: "create", outcome: "succeeded" },
      }
      expect((await post(campaign)).status).toBe(204)
      clock = new Date("2026-09-16T11:00:00.100Z")
      expect((await post(campaign)).status).toBe(204)
      const wallet = { session_id: sid, platform: "web", app_version: "dev", props: campaign.props }
      expect((await post(wallet)).status).toBe(204)
      // A slow request that read its hour before the boundary lands after a current-hour row.
      clock = new Date("2026-09-16T10:59:59.950Z")
      expect((await post({ ...campaign, platform: undefined })).status).toBe(204)
      // A wallet signup in the same hour: it waits for the hour alongside the campaign's rows.
      expect(
        (await post({ platform: "web-signup", app_version: sha, props: campaign.props })).status,
      ).toBe(204)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    const { rows } = await pool.query(
      `SELECT id, created_at,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS') AS utc
       FROM events WHERE platform IS DISTINCT FROM 'web' ORDER BY id`,
    )
    expect(rows.map((row) => [row.id, row.utc])).toEqual([
      ["1", "2026-09-16 10:00:00.000"],
      ["2", "2026-09-16 11:00:00.000"],
      ["4", "2026-09-16 10:00:00.000"],
      ["5", "2026-09-16 10:00:00.000"],
    ])
    const hourOf = (id: string) =>
      (rows.find((row) => row.id === id)!.created_at as Date).toISOString()

    // Only the wallet row is captured inline.
    await forwarder.flush()
    expect(sent().map((event) => event.distinct_id)).toEqual([sid])
    fetchFn.mockClear()

    const state = async () =>
      (
        await pool.query(
          `SELECT to_char(next_hour AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS next_hour,
                  last_id, uuid_key, attempts, last_error
           FROM posthog_passkey_cursor`,
        )
      ).rows[0] as {
        next_hour: string
        last_id: string
        uuid_key: string | null
        attempts: number
        last_error: string | null
      }
    const runAt = (iso: string) =>
      forwardPasskeyEvents(pool, forwarder, { now: () => new Date(iso) })

    // The 10:00 hour closed less than five minutes ago.
    expect(await runAt("2026-09-16T11:04:00Z")).toBe(0)
    expect(fetchFn).not.toHaveBeenCalled()
    const { uuid_key: key } = await state()
    expect(key).toMatch(/^[0-9a-f]{64}$/)

    // PostHog answers 200 without acknowledging: the hour stays unsent, the key and counts stay.
    reply = '{"status":0}'
    expect(await runAt("2026-09-16T11:05:00Z")).toBe(0)
    expect(await state()).toEqual({
      next_hour: "1970-01-01 00:00",
      last_id: "0",
      uuid_key: key,
      attempts: 1,
      last_error: "not_acknowledged",
    })
    const unacknowledged = sent()
    fetchFn.mockClear()

    // The 10:00 hour holds rows 1, 4 and 5, whatever row 2's id says.
    reply = '{"status":1}'
    expect(await runAt("2026-09-16T11:05:00Z")).toBe(3)
    expect(await state()).toEqual({
      next_hour: "2026-09-16 11:00",
      last_id: "5",
      uuid_key: key,
      attempts: 0,
      last_error: null,
    })
    const tenOClock = sent()
    expect(tenOClock).toHaveLength(3)
    for (const event of tenOClock) {
      expect(event).toEqual({
        uuid: expect.stringMatching(UUID_V4),
        event: "passkey_ceremony",
        distinct_id: "anonymous",
        timestamp: hourOf("1"),
        properties: expect.objectContaining({ ceremony: "create", outcome: "succeeded" }),
      })
    }
    expect(hourOf("4")).toBe(hourOf("1"))
    expect(hourOf("5")).toBe(hourOf("1"))
    const uuids = (events: SentEvent[]) => events.map((event) => event.uuid).sort()
    // The resend is the same hour under the same logical identity, not a second set of events.
    expect(uuids(tenOClock)).toEqual(uuids(unacknowledged))
    expect(new Set(uuids(tenOClock)).size).toBe(3)
    expect(tenOClock.filter((event) => event.properties.platform === "web-signup")).toHaveLength(1)
    fetchFn.mockClear()

    expect(await runAt("2026-09-16T12:05:00Z")).toBe(1)
    expect(await state()).toMatchObject({ next_hour: "2026-09-16 12:00", uuid_key: key })
    const elevenOClock = sent()
    expect(elevenOClock.map((event) => event.timestamp)).toEqual([hourOf("2")])
    expect(uuids(tenOClock)).not.toContain(elevenOClock[0].uuid)

    const everything = JSON.stringify([...unacknowledged, ...tenOClock, ...elevenOClock])
    expect(everything).not.toContain(sid)
    expect(everything).not.toContain(key)
    expect(everything).not.toContain(sha)

    fetchFn.mockClear()
    expect(await runAt("2026-09-16T13:05:00Z")).toBe(0)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it("never sends a row that arrived in an hour the cursor had passed, and counts it", async () => {
    const fetchFn = vi.fn(
      async (_url: string, _init: RequestInit) => new Response('{"status":1}', { status: 200 }),
    )
    const forwarder = new PosthogForwarder(
      {
        environment: "staging",
        apiKey: "phc_test",
        host: "https://ph.invalid",
        flushIntervalMs: 60_000,
        maxBatch: 100,
        maxQueue: 100,
      },
      fetchFn,
    )
    const insert = () =>
      pool.query(
        `INSERT INTO events (event, platform, app_version, payload, created_at)
         VALUES ('passkey_ceremony', 'campaign-web', '1',
                 '{"ceremony":"create","outcome":"succeeded"}', '2026-09-16T10:00:00Z')`,
      )
    const runAt = (iso: string) =>
      forwardPasskeyEvents(pool, forwarder, { now: () => new Date(iso) })

    await insert()
    expect(await runAt("2026-09-16T11:05:00Z")).toBe(1)

    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await insert()
      expect(await runAt("2026-09-16T12:05:00Z")).toBe(0)
      expect(fetchFn).toHaveBeenCalledOnce()
      expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
        expect.objectContaining({
          level: "error",
          environment: "staging",
          event: "posthog.passkey.rows_behind",
          rows: 1,
        }),
      ])
    } finally {
      errorLog.mockRestore()
    }
  })
})

describe("hand-off diagnostics", () => {
  it("are stored at the UTC hour with no ids and sent with that hour's passkey rows", async () => {
    const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    const fetchFn = vi.fn(
      async (_url: string, _init: RequestInit) => new Response('{"status":1}', { status: 200 }),
    )
    const forwarder = new PosthogForwarder(
      {
        environment: "staging",
        apiKey: "phc_test",
        host: "https://ph.invalid",
        flushIntervalMs: 60_000,
        maxBatch: 100,
        maxQueue: 100,
      },
      fetchFn,
    )
    const app = express()
    app.use(express.json())
    app.use(
      "/events",
      createEventsRouter(pool, forwarder, () => new Date("2026-09-16T10:42:17.123Z")),
    )
    let server!: Server
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve())
    })
    try {
      const post = (body: Record<string, unknown>) =>
        fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/events`, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0" },
          body: JSON.stringify(body),
        })
      // A wallet envelope with a session id still lands as an anonymous signup-channel row.
      await post({
        event: "handoff_received",
        platform: "web",
        session_id: sid,
        props: { receipt: "rejected", rejection: "no_key" },
      })
      await post({
        event: "handoff_adopted",
        platform: "web-signup",
        app_version: "dev",
        props: { key_source: "handoff", material: "accepted" },
      })
      await post({
        event: "passkey_ceremony",
        platform: "web-signup",
        props: { ceremony: "create", outcome: "succeeded" },
      })
      const { rows } = await pool.query(
        `SELECT event, session_id, platform, user_agent,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS at
         FROM events ORDER BY id`,
      )
      expect(rows).toEqual([
        {
          event: "handoff_received",
          session_id: null,
          platform: null,
          user_agent: null,
          at: "2026-09-16 10:00:00",
        },
        {
          event: "handoff_adopted",
          session_id: null,
          platform: "web-signup",
          user_agent: null,
          at: "2026-09-16 10:00:00",
        },
        {
          event: "passkey_ceremony",
          session_id: null,
          platform: "web-signup",
          user_agent: null,
          at: "2026-09-16 10:00:00",
        },
      ])
      await forwarder.flush()
      expect(fetchFn).not.toHaveBeenCalled()

      expect(
        await forwardPasskeyEvents(pool, forwarder, {
          now: () => new Date("2026-09-16T11:05:00Z"),
        }),
      ).toBe(3)
      const sent: (SentEvent & { event: string })[] = fetchFn.mock.calls.flatMap(
        ([, init]) => JSON.parse(init.body as string).batch,
      )
      const byEvent = Object.fromEntries(sent.map((event) => [event.event, event]))
      expect(Object.keys(byEvent).sort()).toEqual([
        "handoff_adopted",
        "handoff_received",
        "passkey_ceremony",
      ])
      expect(byEvent.handoff_received).toMatchObject({
        distinct_id: "anonymous",
        timestamp: "2026-09-16T10:00:00.000Z",
        properties: { receipt: "rejected", rejection: "no_key" },
      })
      expect(byEvent.handoff_received.properties).not.toHaveProperty("platform")
      expect(byEvent.handoff_adopted.properties).toMatchObject({
        key_source: "handoff",
        material: "accepted",
        platform: "web-signup",
      })
      expect(byEvent.handoff_adopted.properties).not.toHaveProperty("app_version")
      expect(JSON.stringify(sent)).not.toContain(sid)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("has the index the hourly scan reads, beside the two it replaced", async () => {
    const { rows } = await pool.query(
      `SELECT indexname, indexdef FROM pg_indexes
       WHERE indexname IN ('events_passkey_forward_idx', 'events_signup_forward_idx',
                           'events_identifier_free_forward_idx')`,
    )
    expect(rows).toHaveLength(3)
    const current = rows.find((row) => row.indexname === "events_identifier_free_forward_idx")
    for (const event of [
      "passkey_ceremony",
      "handoff_received",
      "handoff_adopted",
      "passkey_divergence",
    ]) {
      expect(current.indexdef).toContain(event)
    }
    expect(current.indexdef).toContain("platform IS DISTINCT FROM 'web'")
  })
})

describe("passkey_divergence", () => {
  it("is stored at the UTC hour with no ids or user agent, and sent once its hour has closed", async () => {
    const sid = "3b9f2c1a-4d5e-4f60-8a7b-9c0d1e2f3a4b"
    const fetchFn = vi.fn(
      async (_url: string, _init: RequestInit) => new Response('{"status":1}', { status: 200 }),
    )
    const forwarder = new PosthogForwarder(
      {
        environment: "staging",
        apiKey: "phc_test",
        host: "https://ph.invalid",
        flushIntervalMs: 60_000,
        maxBatch: 100,
        maxQueue: 100,
      },
      fetchFn,
    )
    const app = express()
    app.use(express.json())
    app.use(
      "/events",
      createEventsRouter(pool, forwarder, () => new Date("2026-09-16T10:42:17.123Z")),
    )
    let server!: Server
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve())
    })
    const divergence = {
      reason: "local_copy_wrong_key",
      ceremony: "unlock",
      os: "macos",
      os_version: "26.2",
      browser: "chrome",
      extension_present: "no",
    }
    try {
      const post = (body: Record<string, unknown>) =>
        fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/events`, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0" },
          body: JSON.stringify({ event: "passkey_divergence", ...body }),
        })
      expect(
        (
          await post({
            session_id: null,
            platform: "web-signup",
            app_version: "dev",
            props: divergence,
          })
        ).status,
      ).toBe(204)
      // A wallet envelope with a session id and extra props still lands as the anonymous row.
      expect(
        (
          await post({
            session_id: sid,
            platform: "web",
            props: { ...divergence, os_version: "26.2.1", route: "same_device" },
          })
        ).status,
      ).toBe(204)
      const { rows } = await pool.query(
        `SELECT session_id, platform, user_agent, payload,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS at
         FROM events ORDER BY id`,
      )
      const { os_version: _version, ...withoutVersion } = divergence
      expect(rows).toEqual([
        {
          session_id: null,
          platform: "web-signup",
          user_agent: null,
          payload: divergence,
          at: "2026-09-16 10:00:00",
        },
        {
          session_id: null,
          platform: null,
          user_agent: null,
          payload: withoutVersion,
          at: "2026-09-16 10:00:00",
        },
      ])
      await forwarder.flush()
      expect(fetchFn).not.toHaveBeenCalled()

      expect(
        await forwardPasskeyEvents(pool, forwarder, {
          now: () => new Date("2026-09-16T11:05:00Z"),
        }),
      ).toBe(2)
      const sent: (SentEvent & { event: string })[] = fetchFn.mock.calls.flatMap(
        ([, init]) => JSON.parse(init.body as string).batch,
      )
      expect(sent.map((event) => event.event)).toEqual(["passkey_divergence", "passkey_divergence"])
      for (const event of sent) {
        expect(event).toMatchObject({
          distinct_id: "anonymous",
          timestamp: "2026-09-16T10:00:00.000Z",
          properties: withoutVersion,
        })
        expect(event.properties).not.toHaveProperty("app_version")
        expect(event.properties).not.toHaveProperty("route")
      }
      // The batch is shuffled: one copy keeps its version, the other never had a valid one.
      expect(sent.map((event) => event.properties.os_version).sort()).toEqual(["26.2", undefined])
      expect(JSON.stringify(sent)).not.toContain(sid)
      expect(JSON.stringify(sent)).not.toContain("26.2.1")
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
