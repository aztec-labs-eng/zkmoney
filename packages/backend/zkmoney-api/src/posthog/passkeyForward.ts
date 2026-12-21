/**
 * PostHog copy of the rows the events route keeps without an identifier: `passkey_ceremony` rows
 * not from the wallet, and the onboarding events. The events route stores them at one
 * UTC hour and captures nothing inline, because PostHog would record the real arrival time and a
 * time-ordered event id. This job sends whole closed hours: the hour's ids shuffled together, each
 * row at that hour under an event uuid derived from its id with a stored key.
 *
 * Postgres is authoritative, so an hour PostHog will not take blocks every later hour instead of
 * being dropped. The block is logged with its counts for alerting, and an operator moves the
 * cursor by hand to step over it (see internal-docs/analytics/dashboards.md §7).
 */
import { createHmac, randomBytes, randomInt } from "node:crypto"
import { setImmediate } from "node:timers/promises"
import type { PoolClient } from "pg"

import { PASSKEY_CEREMONY_EVENT } from "@obsidion/core/passkeyTelemetry"
import { structuredLogRecord } from "@obsidion/service-runtime/logging"

import type { Pool } from "../db/pool.js"
import {
  APP_PLATFORMS,
  FORWARDED_EVENTS,
  ONBOARDING_EVENT_PROPS,
  ONBOARDING_PLATFORMS,
  PASSKEY_SIGNUP_PLATFORM,
  forwardedEnvelope,
  projectOnboardingProps,
  projectPasskeyEnvelope,
  projectPasskeyProps,
  utcHour,
} from "../routes/events.js"
import type { PosthogEvent, PosthogForwarder } from "./forwarder.js"

interface PasskeyRow {
  id: string
  event: string
  platform: string | null
  app_version: string | null
  payload: Record<string, unknown>
}

interface Cursor {
  next_hour: Date
  last_id: string
  uuid_key: string
}

/** Returns an integer in [0, max). */
export type RandomInt = (max: number) => number

export interface PasskeyForwardOptions {
  /** Overrides the database clock, for tests; production leaves every time to Postgres. */
  now?: () => Date
  random?: RandomInt
  idPage?: number
  maxRowsPerHour?: number
  budgetMs?: number
}

export const PASSKEY_FORWARD_INTERVAL_MS = 15 * 60 * 1000
export const PASSKEY_FORWARD_POST_SIZE = 500
/** The rows of one hour, read as ids; the hydrated rows never exceed one post. */
export const PASSKEY_ID_PAGE = 5_000
/** An hour beyond this ships truncated rather than blocking every hour behind it. */
export const PASSKEY_MAX_ROWS_PER_HOUR = 200_000
const MAX_HOURS_PER_RUN = 24
const RUN_BUDGET_MS = 10 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
// PostHog's realtime path is for fresh events; a backlog drain goes down the historical one.
const HISTORICAL_AFTER_MS = 24 * HOUR_MS
// The hour scan reads far more rows than a request does, so it runs past the pool's timeout.
const READ_TIMEOUT = "60s"
/** Rows that arrive after their hour was sent; a window, because scanning all of history is not. */
const BEHIND_WINDOW = "6 hours"

/** The job's rows, as the partial index events_past_user_check_forward_idx defines them. */
export const PASSKEY_ROWS = `event IN (${[PASSKEY_CEREMONY_EVENT, ...ONBOARDING_EVENT_PROPS.keys()]
  .map((event) => `'${event}'`)
  .join(", ")}) AND platform IS DISTINCT FROM 'web'`

/**
 * The first hour still open, from the database clock: an hour is sendable once it has closed and
 * the grace has passed, which is longer than any insert can stay in flight (pool and statement
 * timeouts bound it to ~10s).
 */
const closedBefore = (param: number) =>
  `date_trunc('hour', (COALESCE($${param}::timestamptz, now()) - interval '5 minutes')
    AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`

function log(
  posthog: PosthogForwarder,
  event: string,
  fields: Record<string, string | number> = {},
): void {
  console.error(
    JSON.stringify(
      structuredLogRecord({
        level: "error",
        service: "zkmoney-api",
        environment: posthog.environment,
        event,
        ...fields,
      }),
    ),
  )
}

function shuffle<T>(items: T[], random: RandomInt): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = random(i + 1)
    const item = items[i]
    items[i] = items[j]
    items[j] = item
  }
  return items
}

/**
 * A v4-shaped uuid that is the same for the same row on every send and does not reveal the row id
 * without the key. PostHog treats events with the same uuid, event, timestamp and distinct id as
 * duplicates, but merges them only eventually, in background ClickHouse merges.
 */
function rowUuid(key: string, id: string): string {
  const bytes = createHmac("sha256", key).update(id).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")
}

// Projected again by the row's own event, so a row an older API stored raw leaves in the ingest form.
function toPosthogEvent(row: PasskeyRow, hour: Date, key: string): PosthogEvent | undefined {
  const sent = {
    uuid: rowUuid(key, String(row.id)),
    distinctId: "anonymous",
    timestamp: hour.toISOString(),
  }
  if (ONBOARDING_EVENT_PROPS.has(row.event)) {
    // Stored only on an onboarding platform or none. The signup front's build version stays in
    // Postgres; the app's leaves as its listed release, without the build number.
    const platform =
      row.platform !== null && ONBOARDING_PLATFORMS.has(row.platform) ? row.platform : undefined
    const version =
      platform && APP_PLATFORMS.has(platform) ? row.app_version ?? undefined : undefined
    return {
      ...sent,
      event: row.event,
      properties: {
        ...projectOnboardingProps(row.event, row.payload),
        ...forwardedEnvelope(platform, version),
      },
    }
  }
  if (row.event !== PASSKEY_CEREMONY_EVENT) return undefined
  const envelope = projectPasskeyEnvelope(row.platform, row.app_version)
  // The signup front's build version stays in Postgres. `dev` would otherwise pass the shared rule.
  const version = envelope.platform === PASSKEY_SIGNUP_PLATFORM ? null : envelope.app_version
  return {
    ...sent,
    event: PASSKEY_CEREMONY_EVENT,
    properties: {
      ...projectPasskeyProps(row.payload, envelope.platform),
      ...forwardedEnvelope(envelope.platform ?? undefined, version ?? undefined),
    },
  }
}

/** One post's rows, in the shuffled order of the ids. */
async function hydrate(
  client: PoolClient,
  ids: string[],
  hour: Date,
  key: string,
): Promise<PosthogEvent[]> {
  const { rows } = (await client.query(
    `SELECT id, event, platform, app_version, payload FROM events
     WHERE id = ANY($1::bigint[]) AND ${PASSKEY_ROWS}`,
    [ids],
  )) as { rows: PasskeyRow[] }
  const byId = new Map(rows.map((row) => [String(row.id), row]))
  return ids.flatMap((id) => {
    const row = byId.get(id)
    const event = row && toPosthogEvent(row, hour, key)
    return event ? [event] : []
  })
}

type HourResult =
  | { kind: "done"; rows: number }
  /** No closed hour is waiting. */
  | { kind: "idle" }
  /** PostHog did not acknowledge the hour; it and everything behind it stay unsent. */
  | { kind: "blocked" }
  /** Another writer moved the cursor while the hour was in flight. */
  | { kind: "stale" }

/** Reads the cursor and the oldest closed hour's ids in one snapshot. */
async function readHour(
  client: PoolClient,
  clock: string | null,
  options: PasskeyForwardOptions,
): Promise<{ cursor: Cursor; hour: Date; ids: string[]; truncated: boolean } | null> {
  const idPage = options.idPage ?? PASSKEY_ID_PAGE
  const maxRows = options.maxRowsPerHour ?? PASSKEY_MAX_ROWS_PER_HOUR
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ")
  try {
    await client.query(`SET LOCAL statement_timeout = '${READ_TIMEOUT}'`)
    const {
      rows: [cursor],
    } = (await client.query(`SELECT next_hour, last_id, uuid_key FROM posthog_passkey_cursor`)) as {
      rows: Cursor[]
    }
    const {
      rows: [oldest],
    } = await client.query(
      `SELECT min(created_at) AS at FROM events
       WHERE ${PASSKEY_ROWS} AND created_at >= $1 AND created_at < ${closedBefore(2)}`,
      [cursor.next_hour, clock],
    )
    if (!oldest?.at) return null
    const hour = new Date(utcHour(oldest.at))
    const ids: string[] = []
    let truncated = false
    for (;;) {
      const { rows } = await client.query(
        `SELECT id FROM events
         WHERE ${PASSKEY_ROWS} AND created_at >= $1 AND created_at < $2 AND id > $3
         ORDER BY id LIMIT $4`,
        [hour, new Date(hour.getTime() + HOUR_MS), ids.at(-1) ?? "0", idPage],
      )
      for (const row of rows) ids.push(String(row.id))
      if (rows.length < idPage) break
      if (ids.length >= maxRows) {
        truncated = true
        break
      }
    }
    return { cursor, hour, ids, truncated }
  } finally {
    await client.query("COMMIT")
  }
}

/**
 * Sends the oldest unsent closed hour. The read commits before any post, so no transaction is open
 * across the network, and the cursor moves only from the value the read observed.
 */
async function forwardHour(
  client: PoolClient,
  posthog: PosthogForwarder,
  clock: string | null,
  options: PasskeyForwardOptions,
): Promise<HourResult> {
  const read = await readHour(client, clock, options)
  if (!read) return { kind: "idle" }
  const { cursor, hour, ids, truncated } = read
  const next = new Date(hour.getTime() + HOUR_MS)
  const maxId = ids.at(-1) ?? cursor.last_id
  const nowMs = clock ? new Date(clock).getTime() : Date.now()
  const historical = nowMs - hour.getTime() > HISTORICAL_AFTER_MS

  shuffle(ids, options.random ?? ((max) => randomInt(max)))
  for (let i = 0; i < ids.length; i += PASSKEY_FORWARD_POST_SIZE) {
    const post = ids.slice(i, i + PASSKEY_FORWARD_POST_SIZE)
    const events = await hydrate(client, post, hour, cursor.uuid_key)
    if (!(await posthog.sendAcknowledged(events, { historical }))) {
      await recordBlocked(client, posthog, cursor, hour, ids.length, clock)
      return { kind: "blocked" }
    }
    // One HMAC and one shuffle step per row, on the API's only thread: let requests through.
    await setImmediate()
  }

  const advanced = await client.query(
    `UPDATE posthog_passkey_cursor
     SET next_hour = $1, last_id = GREATEST(last_id, $2), attempts = 0, last_error = $3
     WHERE next_hour = $4`,
    [next, maxId, truncated ? "truncated" : null, cursor.next_hour],
  )
  if (!advanced.rowCount) {
    log(posthog, "posthog.passkey.cursor_stale", { hour: hour.toISOString() })
    return { kind: "stale" }
  }
  if (truncated) {
    log(posthog, "posthog.passkey.hour_truncated", {
      hour: hour.toISOString(),
      rows: ids.length,
    })
  }
  return { kind: "done", rows: ids.length }
}

/** Counts the hour, its attempts and the hours waiting behind it, for alerting. */
async function recordBlocked(
  client: PoolClient,
  posthog: PosthogForwarder,
  cursor: Cursor,
  hour: Date,
  rows: number,
  clock: string | null,
): Promise<void> {
  const {
    rows: [bumped],
  } = await client.query(
    `UPDATE posthog_passkey_cursor SET attempts = attempts + 1, last_error = $1
     WHERE next_hour = $2 RETURNING attempts`,
    ["not_acknowledged", cursor.next_hour],
  )
  const {
    rows: [waiting],
  } = await client.query(
    `SELECT count(DISTINCT date_trunc('hour', created_at AT TIME ZONE 'UTC')) AS hours FROM events
     WHERE ${PASSKEY_ROWS} AND created_at >= $1 AND created_at < ${closedBefore(2)}`,
    [new Date(hour.getTime() + HOUR_MS), clock],
  )
  log(posthog, "posthog.passkey.hour_blocked", {
    hour: hour.toISOString(),
    rows,
    attempts: Number(bumped?.attempts ?? 0),
    hours_waiting: Number(waiting?.hours ?? 0),
  })
}

/** pg error code only, never row contents or the key. */
function logFailure(err: unknown): void {
  console.error("[posthog-passkey] forward failed:", (err as { code?: string }).code ?? "unknown")
}

/** Rows that arrived after their hour was sent: they are never sent, so say so. */
async function reportRowsBehind(client: PoolClient, posthog: PosthogForwarder): Promise<void> {
  const {
    rows: [behind],
  } = await client.query(
    `SELECT count(*) AS rows FROM events, posthog_passkey_cursor c
     WHERE ${PASSKEY_ROWS} AND events.id > c.last_id
       AND events.created_at < c.next_hour
       AND events.created_at >= c.next_hour - interval '${BEHIND_WINDOW}'`,
  )
  const rows = Number(behind?.rows ?? 0)
  if (rows > 0) log(posthog, "posthog.passkey.rows_behind", { rows })
}

/**
 * Sends the closed hours waiting, oldest first, bounded by hour count and wall clock. One replica
 * at a time, through a session advisory lock. Returns rows sent; never throws.
 */
export async function forwardPasskeyEvents(
  pool: Pool,
  posthog: PosthogForwarder,
  options: PasskeyForwardOptions = {},
): Promise<number> {
  if (!FORWARDED_EVENTS.has(PASSKEY_CEREMONY_EVENT)) return 0
  const clock = options.now?.().toISOString() ?? null
  const deadline = Date.now() + (options.budgetMs ?? RUN_BUDGET_MS)
  let client: PoolClient | undefined
  let total = 0
  try {
    client = await pool.connect()
    const lock = await client.query(
      `SELECT pg_try_advisory_lock(hashtext('posthog_passkey_forward')) AS locked`,
    )
    if (!lock.rows[0]?.locked) return 0
    try {
      // Committed on its own, so an hour that fails to ship is resent under the same uuids.
      await client.query(`UPDATE posthog_passkey_cursor SET uuid_key = $1 WHERE uuid_key IS NULL`, [
        randomBytes(32).toString("hex"),
      ])
      for (let hour = 0; hour < MAX_HOURS_PER_RUN && Date.now() < deadline; hour++) {
        const result = await forwardHour(client, posthog, clock, options)
        if (result.kind !== "done") break
        total += result.rows
      }
      await reportRowsBehind(client, posthog)
    } catch (err) {
      // A failure inside the read transaction leaves it open, and an aborted transaction refuses
      // the unlock below — which would strand the lock on this pooled connection.
      await client.query("ROLLBACK").catch(() => {})
      logFailure(err)
    } finally {
      await client
        .query(`SELECT pg_advisory_unlock(hashtext('posthog_passkey_forward'))`)
        .catch(() => {})
    }
    return total
  } catch (err) {
    logFailure(err)
    return total
  } finally {
    client?.release()
  }
}

/** Runs every 15 minutes, first run immediate, one run at a time; the stopper settles that run. */
export function startPasskeyForwardJob(pool: Pool, posthog: PosthogForwarder): () => Promise<void> {
  let active: Promise<number> | undefined
  const tick = () => {
    active ??= forwardPasskeyEvents(pool, posthog).finally(() => {
      active = undefined
    })
  }
  tick()
  const timer = setInterval(tick, PASSKEY_FORWARD_INTERVAL_MS)
  timer.unref?.()
  return async () => {
    clearInterval(timer)
    await active?.catch(() => {})
  }
}
