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

export type RandomInt = (max: number) => number

export interface PasskeyForwardOptions {
  now?: () => Date
  random?: RandomInt
  idPage?: number
  maxRowsPerHour?: number
  budgetMs?: number
}

export const PASSKEY_FORWARD_INTERVAL_MS = 15 * 60 * 1000
export const PASSKEY_FORWARD_POST_SIZE = 500
export const PASSKEY_ID_PAGE = 5_000
export const PASSKEY_MAX_ROWS_PER_HOUR = 200_000
const MAX_HOURS_PER_RUN = 24
const RUN_BUDGET_MS = 10 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const HISTORICAL_AFTER_MS = 24 * HOUR_MS
const READ_TIMEOUT = "60s"
const BEHIND_WINDOW = "6 hours"

export const PASSKEY_ROWS = `event IN (${[PASSKEY_CEREMONY_EVENT, ...ONBOARDING_EVENT_PROPS.keys()]
  .map((event) => `'${event}'`)
  .join(", ")}) AND platform IS DISTINCT FROM 'web'`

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

function rowUuid(key: string, id: string): string {
  const bytes = createHmac("sha256", key).update(id).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")
}

function toPosthogEvent(row: PasskeyRow, hour: Date, key: string): PosthogEvent | undefined {
  const sent = {
    uuid: rowUuid(key, String(row.id)),
    distinctId: "anonymous",
    timestamp: hour.toISOString(),
  }
  if (ONBOARDING_EVENT_PROPS.has(row.event)) {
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
  | { kind: "idle" }
  | { kind: "blocked" }
  | { kind: "stale" }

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

function logFailure(err: unknown): void {
  console.error("[posthog-passkey] forward failed:", (err as { code?: string }).code ?? "unknown")
}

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
