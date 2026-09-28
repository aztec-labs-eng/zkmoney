/**
 * Degraded paylink → PostHog copy. Raw `paylink_events` rows must never be exported wholesale —
 * that would bypass the k=5 read-time gate — so what ships is strictly weaker on every axis:
 * a second pepper re-HMACs the pid (PostHog's id joins to nothing in Postgres), rows wait out a
 * ~24h delay, timestamps are day-truncated on top of the stored hour truncation, and time-to-claim
 * crosses only as server-computed buckets. The k=5 views stay the gated precision path.
 *
 * Postgres is authoritative, so delivery is acknowledged: each batch is posted directly (never
 * through the forwarder's best-effort queue) and the cursor moves only over a batch PostHog
 * acknowledged. A batch PostHog refuses blocks every row behind it instead of being dropped. Every
 * row ships under a uuid derived from its id with the export pepper, so a batch resent after a lost
 * acknowledgement or a failed cursor write carries the same identity and PostHog deduplicates it.
 */
import { createHmac } from "node:crypto"
import type { PoolClient } from "pg"

import { structuredLogRecord } from "@obsidion/service-runtime/logging"

import type { Pool } from "../db/pool.js"
import { forwardedAppVersion } from "../routes/events.js"
import type { PosthogEvent, PosthogForwarder } from "./forwarder.js"

/**
 * Fail closed like ANALYTICS_PEPPER: a weak second pepper would let anyone who can read PostHog
 * brute the mapping back to stored pids. Absent = the paylink copy is off (the passthrough
 * forwarder is unaffected).
 */
export function resolvePosthogPaylinkPepper(env: NodeJS.ProcessEnv = process.env): string | null {
  const pepper = env.POSTHOG_PAYLINK_PEPPER
  if (!pepper) return null
  if (pepper === "REPLACE" || pepper.length < 32) {
    throw new Error(
      "POSTHOG_PAYLINK_PEPPER must not be the seeding sentinel and must be at least 32 chars",
    )
  }
  return pepper
}

/** Same bucket, wallet-side ladder deliberately not reused: these are hour-resolution deltas. */
function timeToClaimBucket(deltaSeconds: number): string {
  if (deltaSeconds < 0) return "out_of_order"
  if (deltaSeconds < 3_600) return "<1h"
  if (deltaSeconds < 86_400) return "<1d"
  if (deltaSeconds < 604_800) return "<1w"
  return ">=1w"
}

interface ForwardableRow {
  id: string | number
  paylink_pid: string
  stage: string
  flavor: string
  amount_bucket: string
  app_version: string | null
  ts_hour: Date
  claim_delta_s: string | number | null
  mature: boolean
}

export const PAYLINK_FORWARD_INTERVAL_MS = 60 * 60 * 1000
/** Rows per post, and so the most any run holds in memory at once. */
export const PAYLINK_FORWARD_BATCH = 500
/** A backlog beyond this many posts drains across later hourly runs. */
const MAX_BATCHES_PER_RUN = 20

const UUID_DOMAIN = "posthog-paylink-uuid:"

/**
 * A v4-shaped uuid, the same for the same row on every send, that reveals neither the row id nor
 * the arrival order without the pepper.
 */
export function paylinkEventUuid(pepper: string, id: string | number): string {
  const bytes = createHmac("sha256", pepper).update(`${UUID_DOMAIN}${id}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")
}

function toPosthogEvent(row: ForwardableRow, pepper: string): PosthogEvent {
  // Day truncation: the stored hour never reaches PostHog.
  const day = new Date(row.ts_hour)
  day.setUTCHours(0, 0, 0, 0)
  const delta = row.claim_delta_s === null ? null : Number(row.claim_delta_s)
  // Same server-owned allowlist as /events: ingest admits arbitrary version strings (hex-address
  // shapes included); anything outside the allowlist drops entirely.
  const appVersion = forwardedAppVersion(row.app_version ?? undefined)
  return {
    uuid: paylinkEventUuid(pepper, row.id),
    event: "paylink_funnel",
    distinctId: createHmac("sha256", pepper).update(row.paylink_pid).digest("hex").slice(0, 32),
    timestamp: day.toISOString(),
    properties: {
      stage: row.stage,
      flavor: row.flavor,
      amount_bucket: row.amount_bucket,
      ...(appVersion ? { app_version: appVersion } : {}),
      // Claims with no created sibling (creator never consented) carry no bucket.
      ...(row.stage === "claimed" && delta !== null
        ? { time_to_claim: timeToClaimBucket(delta) }
        : {}),
    },
  }
}

function log(posthog: PosthogForwarder, event: string, fields: Record<string, number> = {}): void {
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

/**
 * The next rows past the cursor, as the cursor read saw it. Rows are taken as a contiguous id
 * prefix, stopping at the first row still inside the 24h delay, so a row whose transaction-start
 * timestamp lags its id (ids and `now()` are not jointly monotonic under concurrency) is waited
 * for, never skipped.
 */
async function readBatch(
  client: PoolClient,
): Promise<{ cursor: string; rows: ForwardableRow[]; more: boolean }> {
  const {
    rows: [{ last_forwarded_id: cursor }],
  } = (await client.query(`SELECT last_forwarded_id FROM posthog_paylink_cursor`)) as {
    rows: { last_forwarded_id: string }[]
  }
  const { rows } = (await client.query(
    `SELECT e.id, e.paylink_pid, e.stage, e.flavor, e.amount_bucket, e.app_version, e.ts_hour,
            e.ts_hour <= now() - interval '24 hours' AS mature,
            CASE WHEN e.stage = 'claimed' THEN
              (SELECT extract(epoch FROM (e.ts_hour - min(c.ts_hour)))
               FROM paylink_events c
               WHERE c.paylink_pid = e.paylink_pid AND c.stage = 'created')
            END AS claim_delta_s
     FROM paylink_events e
     WHERE e.id > $1
     ORDER BY e.id
     LIMIT $2`,
    [cursor, PAYLINK_FORWARD_BATCH],
  )) as { rows: ForwardableRow[] }
  const firstYoung = rows.findIndex((row) => !row.mature)
  const matured = firstYoung === -1 ? rows : rows.slice(0, firstYoung)
  return {
    cursor: String(cursor),
    rows: matured,
    more: firstYoung === -1 && rows.length === PAYLINK_FORWARD_BATCH,
  }
}

/**
 * Ship matured rows in acknowledged batches, up to MAX_BATCHES_PER_RUN per call. Returns rows
 * PostHog acknowledged. Never throws.
 *
 * One replica at a time, through a session advisory lock; the cursor moves only from the value the
 * batch was read under, so a writer that raced it stops the run rather than skipping rows.
 */
export async function forwardPaylinkEvents(
  pool: Pool,
  posthog: PosthogForwarder,
  paylinkPepper: string,
): Promise<number> {
  let client: PoolClient | undefined
  let total = 0
  try {
    client = await pool.connect()
    const lock = await client.query(
      `SELECT pg_try_advisory_lock(hashtext('posthog_paylink_forward')) AS locked`,
    )
    if (!lock.rows[0]?.locked) return 0
    try {
      for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
        const { cursor, rows, more } = await readBatch(client)
        if (rows.length === 0) break
        const events = rows.map((row) => toPosthogEvent(row, paylinkPepper))
        if (!(await posthog.sendAcknowledged(events, { historical: true }))) {
          const {
            rows: [bumped],
          } = await client.query(
            `UPDATE posthog_paylink_cursor SET attempts = attempts + 1, last_error = $1
             WHERE last_forwarded_id = $2 RETURNING attempts`,
            ["not_acknowledged", cursor],
          )
          log(posthog, "posthog.paylink.batch_blocked", {
            rows: rows.length,
            attempts: Number(bumped?.attempts ?? 0),
          })
          break
        }
        const advanced = await client.query(
          `UPDATE posthog_paylink_cursor
           SET last_forwarded_id = $1, attempts = 0, last_error = NULL
           WHERE last_forwarded_id = $2`,
          [rows[rows.length - 1].id, cursor],
        )
        if (!advanced.rowCount) {
          log(posthog, "posthog.paylink.cursor_stale")
          break
        }
        total += rows.length
        if (!more) break
      }
    } finally {
      await client
        .query(`SELECT pg_advisory_unlock(hashtext('posthog_paylink_forward'))`)
        .catch(() => {})
    }
    return total
  } catch (err) {
    // pg error code only — never row contents.
    console.error("[posthog-paylink] forward failed:", (err as { code?: string }).code ?? "unknown")
    return total
  } finally {
    client?.release()
  }
}

/** Hourly, first run immediate, one run at a time; the stopper settles that run. */
export function startPaylinkForwardJob(
  pool: Pool,
  posthog: PosthogForwarder,
  paylinkPepper: string,
): () => Promise<void> {
  let active: Promise<number> | undefined
  const tick = () => {
    active ??= forwardPaylinkEvents(pool, posthog, paylinkPepper).finally(() => {
      active = undefined
    })
  }
  tick()
  const timer = setInterval(tick, PAYLINK_FORWARD_INTERVAL_MS)
  timer.unref?.()
  return async () => {
    clearInterval(timer)
    await active?.catch(() => {})
  }
}
