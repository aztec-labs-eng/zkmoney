import { readFileSync } from "node:fs"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { Pool } from "../../src/db/pool.js"
import { PosthogForwarder } from "../../src/posthog/forwarder.js"
import {
  PASSKEY_ROWS,
  forwardPasskeyEvents,
  type PasskeyForwardOptions,
  type RandomInt,
} from "../../src/posthog/passkeyForward.js"
import { ONBOARDING_EVENT_PROPS, utcHour } from "../../src/routes/events.js"

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const props = { ceremony: "create", outcome: "succeeded", provider: "icloud_keychain" }
const flags = {
  metrics_environment: "staging",
  $process_person_profile: false,
  $process_person_profiles: false,
  $geoip_disable: true,
}
const HOUR_MS = 60 * 60 * 1000
const at = (iso: string) => new Date(iso)

interface StoredRow {
  id: string
  event: string
  platform: string | null
  app_version: string | null
  payload: Record<string, unknown>
  created_at: Date
}
interface SentEvent {
  uuid: string
  event: string
  distinct_id: string
  timestamp: string
  properties: Record<string, unknown>
}

let nextId = 1
const row = (patch: Partial<StoredRow> = {}): StoredRow => ({
  id: String(nextId++),
  event: "passkey_ceremony",
  platform: "campaign-web",
  app_version: "1",
  payload: props,
  created_at: at("2026-09-16T10:00:00Z"),
  ...patch,
})

// Postgres stand-in: an events table and the single cursor row. Each statement is matched by its
// shape, and the cursor updates honour their compare-and-set and GREATEST semantics.
let table: StoredRow[] = []
let cursor: {
  next_hour: Date
  last_id: string
  uuid_key: string | null
  attempts: number
  last_error: string | null
}
let lockGranted = true
/** Runs before each statement, so a test can move the cursor under a run. */
let onStatement: (sql: string) => void = () => {}

const GRACE_MS = 5 * 60 * 1000
const closedBefore = (clock: unknown) =>
  new Date(utcHour(new Date(new Date(String(clock)).getTime() - GRACE_MS)))
const HOURLY = new Set(["passkey_ceremony", ...ONBOARDING_EVENT_PROPS.keys()])
const passkeyRows = () => table.filter((r) => HOURLY.has(r.event) && r.platform !== "web")
const inRange = (from: unknown, to: unknown) =>
  passkeyRows().filter((r) => r.created_at >= (from as Date) && r.created_at < (to as Date))

const query = vi.fn(async (raw: string, params: unknown[] = []) => {
  const sql = raw.trim().replace(/\s+/g, " ")
  onStatement(sql)
  if (sql.startsWith("SELECT pg_try_advisory_lock")) return { rows: [{ locked: lockGranted }] }
  if (sql.startsWith("SELECT pg_advisory_unlock")) return { rows: [{ unlocked: true }] }
  if (sql.startsWith("UPDATE posthog_passkey_cursor SET uuid_key")) {
    cursor.uuid_key ??= params[0] as string
    return { rows: [], rowCount: 1 }
  }
  if (sql.startsWith("SELECT next_hour, last_id, uuid_key FROM posthog_passkey_cursor")) {
    return { rows: [{ ...cursor }] }
  }
  if (sql.startsWith("SELECT min(created_at) AS at FROM events")) {
    const times = inRange(params[0], closedBefore(params[1])).map((r) => r.created_at.getTime())
    return { rows: [{ at: times.length ? new Date(Math.min(...times)) : null }] }
  }
  if (sql.startsWith("SELECT id FROM events")) {
    const page = inRange(params[0], params[1])
      .filter((r) => BigInt(r.id) > BigInt(params[2] as string))
      .sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)))
      .slice(0, params[3] as number)
    return { rows: page.map((r) => ({ id: r.id })) }
  }
  if (
    sql.startsWith("SELECT id, event, platform, app_version, payload FROM events WHERE id = ANY")
  ) {
    const ids = new Set(params[0] as string[])
    return {
      rows: passkeyRows()
        .filter((r) => ids.has(r.id))
        .map(({ created_at: _c, ...r }) => r),
    }
  }
  if (sql.startsWith("UPDATE posthog_passkey_cursor SET next_hour")) {
    if (cursor.next_hour.getTime() !== (params[3] as Date).getTime())
      return { rows: [], rowCount: 0 }
    cursor.next_hour = params[0] as Date
    cursor.last_id =
      BigInt(params[1] as string) > BigInt(cursor.last_id) ? (params[1] as string) : cursor.last_id
    cursor.attempts = 0
    cursor.last_error = params[2] as string | null
    return { rows: [], rowCount: 1 }
  }
  if (sql.startsWith("UPDATE posthog_passkey_cursor SET attempts")) {
    if (cursor.next_hour.getTime() !== (params[1] as Date).getTime())
      return { rows: [], rowCount: 0 }
    cursor.attempts += 1
    cursor.last_error = params[0] as string
    return { rows: [{ attempts: cursor.attempts }], rowCount: 1 }
  }
  if (sql.startsWith("SELECT count(DISTINCT date_trunc")) {
    const hours = new Set(
      inRange(params[0], closedBefore(params[1])).map((r) => utcHour(r.created_at)),
    )
    return { rows: [{ hours: String(hours.size) }] }
  }
  if (sql.startsWith("SELECT count(*) AS rows FROM events, posthog_passkey_cursor c")) {
    const behind = passkeyRows().filter(
      (r) =>
        BigInt(r.id) > BigInt(cursor.last_id) &&
        r.created_at < cursor.next_hour &&
        r.created_at >= new Date(cursor.next_hour.getTime() - 6 * HOUR_MS),
    )
    return { rows: [{ rows: String(behind.length) }] }
  }
  return { rows: [] }
})
const release = vi.fn()
const pool = { connect: async () => ({ query, release }) } as unknown as Pool
const statements = () => query.mock.calls.map((c) => (c[0] as string).trim().replace(/\s+/g, " "))

// PostHog replies, one per post; unlisted posts are acknowledged.
let replies: (() => Response)[] = []
const ack = () => new Response('{"status":1}', { status: 200 })
const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => (replies.shift() ?? ack)())
const posthog = new PosthogForwarder(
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
const bodies = () => fetchFn.mock.calls.map(([, init]) => JSON.parse(init.body as string))
const posts = (): SentEvent[][] => bodies().map((body) => body.batch)
const logged = () =>
  errorLog.mock.calls.flatMap(([line]) =>
    typeof line === "string" && line.startsWith("{") ? [JSON.parse(line)] : [],
  )

// Deterministic shuffles (Park–Miller); seed must be non-zero.
const seeded = (seed: number): RandomInt => {
  let state = seed
  return (max) => {
    state = (state * 48271) % 2147483647
    return state % max
  }
}
// The 10:00 hour closed five minutes ago; 11:00 is still open.
const run = (now = "2026-09-16T11:05:00Z", options: PasskeyForwardOptions = {}) =>
  forwardPasskeyEvents(pool, posthog, { now: () => at(now), random: seeded(7), ...options })

let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  nextId = 1
  table = []
  cursor = { next_hour: new Date(0), last_id: "0", uuid_key: null, attempts: 0, last_error: null }
  lockGranted = true
  onStatement = () => {}
  replies = []
  fetchFn.mockClear()
  query.mockClear()
  release.mockClear()
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
})

describe("forwardPasskeyEvents", () => {
  it("sends a closed hour at that hour, anonymous, under v4 uuids", async () => {
    table = [row(), row({ platform: null, app_version: null })]
    expect(await run()).toBe(2)

    const [post] = posts()
    expect(post).toHaveLength(2)
    expect(post).toEqual(
      expect.arrayContaining([
        {
          uuid: expect.stringMatching(UUID_V4),
          event: "passkey_ceremony",
          distinct_id: "anonymous",
          timestamp: "2026-09-16T10:00:00.000Z",
          properties: { ...props, platform: "campaign-web", app_version: "1", ...flags },
        },
        {
          uuid: expect.stringMatching(UUID_V4),
          event: "passkey_ceremony",
          distinct_id: "anonymous",
          timestamp: "2026-09-16T10:00:00.000Z",
          properties: { ...props, ...flags },
        },
      ]),
    )
    expect(post[0].uuid).not.toBe(post[1].uuid)
    expect(cursor).toMatchObject({
      next_hour: at("2026-09-16T11:00:00Z"),
      last_id: "2",
      attempts: 0,
      last_error: null,
    })
    expect(bodies()[0]).not.toHaveProperty("historical_migration")
    expect(logged()).toEqual([])
    expect(release).toHaveBeenCalledOnce()
  })

  it("reads only the hourly rows not from the wallet, as the index defines them", async () => {
    table = [row()]
    await run()
    for (const sql of statements().filter((s) => s.includes("FROM events"))) {
      expect(sql).toContain(PASSKEY_ROWS)
    }
    expect(
      readFileSync(
        new URL("../../src/db/migrations/018_in_app_card_forward_index.sql", import.meta.url),
        "utf8",
      ),
    ).toContain(PASSKEY_ROWS)
  })

  it("sends the in-app card events with their closed props, anonymous and without a version", async () => {
    table = [
      row({
        event: "onboarding_in_app_shown",
        platform: "web-signup",
        app_version: "abc123",
        payload: { when: "up_front", in_app: "ios_x", screen: "onboarding", tag: "alice" },
      }),
      row({
        event: "onboarding_in_app_exit",
        platform: "web-signup",
        app_version: "abc123",
        payload: { when: "after_miss", in_app: "android_x", screen: "enter", control: "copy_link" },
      }),
    ]
    expect(await run()).toBe(2)
    expect(posts()[0]).toEqual(
      expect.arrayContaining([
        {
          uuid: expect.stringMatching(UUID_V4),
          event: "onboarding_in_app_shown",
          distinct_id: "anonymous",
          timestamp: "2026-09-16T10:00:00.000Z",
          properties: {
            when: "up_front",
            in_app: "ios_x",
            screen: "onboarding",
            platform: "web-signup",
            ...flags,
          },
        },
        {
          uuid: expect.stringMatching(UUID_V4),
          event: "onboarding_in_app_exit",
          distinct_id: "anonymous",
          timestamp: "2026-09-16T10:00:00.000Z",
          properties: {
            when: "after_miss",
            in_app: "android_x",
            screen: "enter",
            control: "copy_link",
            platform: "web-signup",
            ...flags,
          },
        },
      ]),
    )
  })

  it("shuffles the whole hour before splitting it into posts", async () => {
    table = Array.from({ length: 600 }, (_, i) => row({ payload: { ...props, os_major: i + 1 } }))
    expect(await run()).toBe(600)

    const majors = posts().map((post) => post.map((event) => event.properties.os_major as number))
    expect(majors.map((post) => post.length)).toEqual([500, 100])
    expect(majors[0].some((major) => major > 500)).toBe(true)
    expect(majors[1].some((major) => major <= 500)).toBe(true)
    expect(majors.flat().sort((a, b) => a - b)).toEqual(table.map((_, i) => i + 1))
  })

  it("pages a large hour by id and posts every row of it once", async () => {
    table = Array.from({ length: 1_200 }, () => row())
    expect(await run("2026-09-16T11:05:00Z", { idPage: 500 })).toBe(1_200)

    // Three id pages, then three posts of the shuffled hour.
    expect(statements().filter((s) => s.startsWith("SELECT id FROM events"))).toHaveLength(3)
    const sent = posts()
    expect(sent.map((post) => post.length)).toEqual([500, 500, 200])
    expect(new Set(sent.flat().map((event) => event.uuid)).size).toBe(1_200)
    expect(cursor.last_id).toBe("1200")
  })

  it("truncates an hour past the cap instead of blocking on it forever", async () => {
    table = Array.from({ length: 7 }, () => row())
    expect(await run("2026-09-16T11:05:00Z", { idPage: 2, maxRowsPerHour: 4 })).toBe(4)

    expect(posts()[0]).toHaveLength(4)
    expect(cursor).toMatchObject({ next_hour: at("2026-09-16T11:00:00Z"), last_error: "truncated" })
    expect(logged()).toEqual([
      expect.objectContaining({ event: "posthog.passkey.hour_truncated", rows: 4 }),
      // The rows past the cap stay in Postgres and are reported as unsent.
      expect.objectContaining({ event: "posthog.passkey.rows_behind", rows: 3 }),
    ])
  })

  it("sends each hour as its own unit, oldest first, whatever the id order", async () => {
    table = [
      row({ created_at: at("2026-09-16T10:00:00Z") }),
      row({ created_at: at("2026-09-16T09:00:00Z") }),
      row({ created_at: at("2026-09-16T10:00:00Z") }),
      // Inserted late with an older hour.
      row({ created_at: at("2026-09-16T09:00:00Z") }),
    ]
    expect(await run()).toBe(4)

    expect(posts().map((post) => post.map((event) => event.timestamp))).toEqual([
      ["2026-09-16T09:00:00.000Z", "2026-09-16T09:00:00.000Z"],
      ["2026-09-16T10:00:00.000Z", "2026-09-16T10:00:00.000Z"],
    ])
    expect(cursor.next_hour).toEqual(at("2026-09-16T11:00:00Z"))
  })

  it("waits five minutes after the hour closes", async () => {
    table = [row()]
    expect(await run("2026-09-16T11:04:59.999Z")).toBe(0)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(cursor.next_hour).toEqual(new Date(0))
  })

  it("sends a backlog hour down the historical path", async () => {
    table = [row({ created_at: at("2026-09-14T10:00:00Z") }), row()]
    expect(await run()).toBe(2)
    expect(bodies().map((body) => body.historical_migration)).toEqual([true, undefined])
  })

  it("blocks every later hour while PostHog refuses one, and clears when it takes it", async () => {
    table = [row({ created_at: at("2026-09-16T09:00:00Z") }), row()]
    replies = [() => new Response('{"status":0}', { status: 200 })]
    expect(await run()).toBe(0)

    expect(fetchFn).toHaveBeenCalledOnce()
    expect(cursor).toMatchObject({
      next_hour: new Date(0),
      attempts: 1,
      last_error: "not_acknowledged",
    })
    expect(logged()).toEqual([
      expect.objectContaining({
        level: "error",
        service: "zkmoney-api",
        environment: "staging",
        event: "posthog.passkey.hour_blocked",
        hour: "2026-09-16T09:00:00.000Z",
        rows: 1,
        attempts: 1,
        hours_waiting: 1,
      }),
    ])

    // A second refusal counts up; the acknowledged run then clears both hours.
    replies = [() => new Response('{"status":0}', { status: 200 })]
    expect(await run()).toBe(0)
    expect(cursor.attempts).toBe(2)
    fetchFn.mockClear()

    expect(await run()).toBe(2)
    expect(posts()).toHaveLength(2)
    expect(cursor).toMatchObject({
      next_hour: at("2026-09-16T11:00:00Z"),
      attempts: 0,
      last_error: null,
    })
  })

  it("resends the whole hour under the same uuids when a later post fails", async () => {
    table = Array.from({ length: 600 }, () => row())
    replies = [ack, () => new Response('{"status":0}', { status: 200 })]
    expect(await run("2026-09-16T11:05:00Z", { random: seeded(1) })).toBe(0)
    expect(cursor.next_hour).toEqual(new Date(0))
    const failed = posts().flat()
    fetchFn.mockClear()

    expect(await run("2026-09-16T11:05:00Z", { random: seeded(2) })).toBe(600)
    const resent = posts().flat()
    const uuids = (events: SentEvent[]) => events.map((event) => event.uuid).sort()
    expect(uuids(resent)).toEqual(uuids(failed))
    expect(new Set(uuids(resent)).size).toBe(600)
  })

  it("sends a mixed hour, each row under its own event and vocabulary", async () => {
    const received = { receipt: "rejected", rejection: "no_key", extra: "dropped" }
    table = [
      row({ platform: "web-signup", app_version: "dev" }),
      row({
        event: "handoff_received",
        platform: "web-signup",
        app_version: "dev",
        payload: received,
      }),
      row({
        event: "handoff_adopted",
        platform: null,
        app_version: null,
        payload: { key_source: "handoff", material: "accepted" },
      }),
      row({
        event: "onboarding_failed",
        platform: null,
        app_version: null,
        payload: { step: "claim", code: "userop_timeout", tag: "alice" },
      }),
      // Not an hourly event: never read, never sent.
      row({ event: "campaign_wallet_handoff", platform: "campaign-web" }),
      // Stored inline under a device id before the onboarding stream: never sent again.
      row({ event: "wallet_entered", platform: "web", app_version: "dev" }),
    ]
    expect(await run()).toBe(4)

    const byEvent = Object.fromEntries(posts()[0].map((event) => [event.event, event]))
    expect(Object.keys(byEvent).sort()).toEqual([
      "handoff_adopted",
      "handoff_received",
      "onboarding_failed",
      "passkey_ceremony",
    ])
    for (const event of Object.values(byEvent)) {
      expect(event).toMatchObject({
        distinct_id: "anonymous",
        timestamp: "2026-09-16T10:00:00.000Z",
      })
      expect(event.uuid).toMatch(UUID_V4)
    }
    expect(byEvent.passkey_ceremony.properties).toEqual({
      ...props,
      platform: "web-signup",
      ...flags,
    })
    expect(byEvent.handoff_received.properties).toEqual({
      receipt: "rejected",
      rejection: "no_key",
      platform: "web-signup",
      ...flags,
    })
    expect(byEvent.handoff_adopted.properties).toEqual({
      key_source: "handoff",
      material: "accepted",
      ...flags,
    })
    expect(byEvent.onboarding_failed.properties).toEqual({
      step: "claim",
      code: "userop_timeout",
      ...flags,
    })
  })

  it("resends a mixed hour under the same uuids after PostHog refused it", async () => {
    table = [
      row(),
      row({ event: "handoff_received", platform: "web-signup", payload: { receipt: "accepted" } }),
      row({ event: "handoff_adopted", platform: "web-signup", payload: { key_source: "cache" } }),
    ]
    replies = [() => new Response('{"status":0}', { status: 200 })]
    expect(await run()).toBe(0)
    expect(cursor.next_hour).toEqual(new Date(0))
    const refused = posts().flat()
    fetchFn.mockClear()

    expect(await run()).toBe(3)
    const resent = posts().flat()
    const sent = (events: SentEvent[]) => events.map((e) => `${e.event} ${e.uuid}`).sort()
    expect(sent(resent)).toEqual(sent(refused))
    expect(cursor).toMatchObject({ next_hour: at("2026-09-16T11:00:00Z"), attempts: 0 })
  })

  it.each<[string, () => Response]>([
    ["status 0", () => new Response('{"status":0}', { status: 200 })],
    ["an HTML body", () => new Response("<html>ok</html>", { status: 200 })],
    ["an empty body", () => new Response(null, { status: 200 })],
    ["HTTP 503", () => new Response('{"status":1}', { status: 503 })],
    [
      "a network error",
      () => {
        throw new Error("network down")
      },
    ],
  ])("keeps the hour unsent when PostHog answers with %s", async (_name, reply) => {
    table = [row()]
    replies = [reply]
    expect(await run()).toBe(0)
    expect(fetchFn).toHaveBeenCalledOnce()
    expect(cursor).toMatchObject({ next_hour: new Date(0), attempts: 1 })
  })

  it("leaves the cursor alone when another writer moved it mid-run", async () => {
    table = [row()]
    onStatement = (sql) => {
      if (sql.startsWith("SELECT id, event, platform"))
        cursor.next_hour = at("2026-09-16T11:00:00Z")
    }
    expect(await run()).toBe(0)

    const advance = statements().find((s) =>
      s.startsWith("UPDATE posthog_passkey_cursor SET next_hour"),
    )
    expect(advance).toContain("WHERE next_hour = $4")
    expect(advance).toContain("GREATEST(last_id, $2)")
    expect(cursor.next_hour).toEqual(at("2026-09-16T11:00:00Z"))
    expect(logged()).toEqual([
      expect.objectContaining({ event: "posthog.passkey.cursor_stale" }),
      expect.objectContaining({ event: "posthog.passkey.rows_behind", rows: 1 }),
    ])
  })

  it("counts a row that arrived in an hour the cursor had passed", async () => {
    table = [row()]
    expect(await run()).toBe(1)
    expect(logged()).toEqual([])

    table.push(row({ created_at: at("2026-09-16T10:30:00Z") }))
    expect(await run("2026-09-16T12:05:00Z")).toBe(0)
    expect(fetchFn).toHaveBeenCalledOnce() // only the first run's post
    expect(logged()).toEqual([
      expect.objectContaining({ event: "posthog.passkey.rows_behind", rows: 1 }),
    ])
  })

  it("sends a stored row only in the ingest form", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567"
    table = [
      row({
        platform: "ios",
        app_version: "dev",
        payload: {
          ...props,
          flow: "enter",
          aaguid: "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
          os_major: 15.5,
          os: "macos",
        },
      }),
      row({ app_version: "dev", payload: { ...props, os: "ios" } }),
      row({ app_version: sha, payload: { ...props, os: "android" } }),
      row({ platform: "web\nweird", app_version: "1", payload: { ...props, os: "windows" } }),
    ]
    await run()

    const byOs = Object.fromEntries(
      posts()[0].map((event) => [event.properties.os as string, event]),
    )
    expect(byOs.macos.properties).toEqual({ ...props, os: "macos", ...flags })
    expect(byOs.ios.properties).toEqual({ ...props, os: "ios", platform: "campaign-web", ...flags })
    expect(byOs.android.properties).toEqual({
      ...props,
      os: "android",
      platform: "campaign-web",
      ...flags,
    })
    expect(byOs.windows.properties).toEqual({ ...props, os: "windows", ...flags })
    expect(JSON.stringify(posts())).not.toContain(sha)
  })

  it("leaves the signup front's build version behind, dev included", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567"
    table = [
      row({ platform: "web-signup", app_version: sha, payload: { ...props, os: "ios" } }),
      row({ platform: "web-signup", app_version: "dev", payload: { ...props, os: "android" } }),
      // The campaign keeps its own version on the same send, so this is not a blanket strip.
      row({ app_version: "1", payload: { ...props, os: "macos" } }),
    ]
    await run()

    const byOs = Object.fromEntries(
      posts()[0].map((event) => [event.properties.os as string, event]),
    )
    expect(byOs.ios.properties).toEqual({ ...props, os: "ios", platform: "web-signup", ...flags })
    expect(byOs.android.properties).toEqual({
      ...props,
      os: "android",
      platform: "web-signup",
      ...flags,
    })
    expect(byOs.macos.properties).toEqual({
      ...props,
      os: "macos",
      platform: "campaign-web",
      app_version: "1",
      ...flags,
    })
    expect(JSON.stringify(posts())).not.toContain(sha)
  })

  it("carries the laptop phone check from both fronts, and only its listed values", async () => {
    table = [
      row({ payload: { ...props, os: "windows", phone_reach: "no_hybrid" } }),
      row({
        platform: "web-signup",
        app_version: "dev",
        payload: { ...props, os: "macos", phone_reach: "ok" },
      }),
      row({ payload: { ...props, os: "linux", phone_reach: "below_floor" } }),
    ]
    await run()

    const byOs = Object.fromEntries(
      posts()[0].map((event) => [event.properties.os as string, event]),
    )
    expect(byOs.windows.properties.phone_reach).toBe("no_hybrid")
    expect(byOs.macos.properties.phone_reach).toBe("ok")
    expect(byOs.linux.properties).not.toHaveProperty("phone_reach")
  })

  it("carries where the passkey was made from both fronts, and only its listed values", async () => {
    table = [
      row({ payload: { ...props, os: "macos", made_on: "ios_browser" } }),
      row({
        platform: "web-signup",
        app_version: "dev",
        payload: { ...props, os: "windows", made_on: "unknown" },
      }),
      row({ payload: { ...props, os: "linux", made_on: "mars" } }),
    ]
    await run()

    const byOs = Object.fromEntries(
      posts()[0].map((event) => [event.properties.os as string, event]),
    )
    expect(byOs.macos.properties.made_on).toBe("ios_browser")
    expect(byOs.windows.properties.made_on).toBe("unknown")
    expect(byOs.linux.properties).not.toHaveProperty("made_on")
  })

  it("carries the browser's error name and the phone's authenticator answer, listed values only", async () => {
    table = [
      row({
        payload: {
          ...props,
          os: "android",
          error_name: "NotReadableError",
          platform_authenticator: "no",
        },
      }),
      row({
        platform: "web-signup",
        app_version: "dev",
        payload: { ...props, os: "ios", error_name: "other", platform_authenticator: "unknown" },
      }),
      row({
        payload: {
          ...props,
          os: "linux",
          error_name: "An unknown error occurred while talking to the credential manager.",
          platform_authenticator: true,
        },
      }),
    ]
    await run()

    const byOs = Object.fromEntries(
      posts()[0].map((event) => [event.properties.os as string, event]),
    )
    expect(byOs.android.properties.error_name).toBe("NotReadableError")
    expect(byOs.android.properties.platform_authenticator).toBe("no")
    expect(byOs.ios.properties.error_name).toBe("other")
    expect(byOs.ios.properties.platform_authenticator).toBe("unknown")
    expect(byOs.linux.properties).not.toHaveProperty("error_name")
    expect(byOs.linux.properties).not.toHaveProperty("platform_authenticator")
  })

  it("generates the uuid key once and never sends it", async () => {
    table = [row()]
    await run()
    const key = cursor.uuid_key
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    table.push(row({ created_at: at("2026-09-16T11:00:00Z") }))
    await run("2026-09-16T12:05:00Z")
    expect(cursor.uuid_key).toBe(key)
    expect(posts()).toHaveLength(2)
    expect(JSON.stringify(posts())).not.toContain(key)
  })

  it("stops after a day of hours per run and resumes from the cursor", async () => {
    table = Array.from({ length: 30 }, (_, i) =>
      row({ created_at: new Date(Date.UTC(2026, 8, 15, i)) }),
    )
    expect(await run("2026-09-17T00:05:00Z")).toBe(24)
    expect(cursor.next_hour).toEqual(new Date(Date.UTC(2026, 8, 16, 0)))
    expect(await run("2026-09-17T00:05:00Z")).toBe(6)
    expect(cursor.next_hour).toEqual(new Date(Date.UTC(2026, 8, 16, 6)))
  })

  it("stops when the run is out of wall-clock budget", async () => {
    table = [row()]
    expect(await run("2026-09-16T11:05:00Z", { budgetMs: 0 })).toBe(0)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(cursor.next_hour).toEqual(new Date(0))
  })

  it("yields to the replica holding the advisory lock", async () => {
    lockGranted = false
    table = [row()]
    expect(await run()).toBe(0)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(statements()).not.toContain(
      "SELECT pg_advisory_unlock(hashtext('posthog_passkey_forward'))",
    )
    expect(release).toHaveBeenCalledOnce()
  })

  it("releases the advisory lock after every run", async () => {
    table = [row()]
    await run()
    expect(statements().at(-1)).toContain("pg_advisory_unlock")
  })

  it("swallows query failures and keeps the cursor", async () => {
    table = [row()]
    query.mockRejectedValueOnce(Object.assign(new Error("down"), { code: "57P01" }))
    await expect(run()).resolves.toBe(0)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(cursor.next_hour).toEqual(new Date(0))
    expect(release).toHaveBeenCalledOnce()
  })

  it("rolls back a failed read before unlocking, so the lock never strands", async () => {
    table = [row()]
    // The hour read times out, as a busy hour would without the raised statement timeout.
    onStatement = (sql) => {
      if (sql.startsWith("SELECT min(created_at)")) {
        throw Object.assign(new Error("canceling statement"), { code: "57014" })
      }
    }
    await expect(run()).resolves.toBe(0)

    const after = statements().slice(statements().lastIndexOf("ROLLBACK"))
    expect(after).toHaveLength(2)
    expect(after[1]).toContain("pg_advisory_unlock")
    expect(cursor.next_hour).toEqual(new Date(0))
    expect(release).toHaveBeenCalledOnce()
  })

  it("raises the statement timeout for the hour read", async () => {
    table = [row()]
    await run()
    expect(statements()).toContain("BEGIN ISOLATION LEVEL REPEATABLE READ")
    expect(statements()).toContain("SET LOCAL statement_timeout = '60s'")
    // The read commits before the rows are hydrated and posted.
    const commit = statements().indexOf("COMMIT")
    const hydrate = statements().findIndex((s) => s.startsWith("SELECT id, event, platform"))
    expect(commit).toBeGreaterThan(-1)
    expect(hydrate).toBeGreaterThan(commit)
  })
})
