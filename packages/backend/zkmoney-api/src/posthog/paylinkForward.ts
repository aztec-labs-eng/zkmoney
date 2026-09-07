/**
 * Degraded paylink → PostHog copy. Raw `paylink_events` rows must never be exported wholesale —
 * that would bypass the k=5 read-time gate — so what ships is strictly weaker on every axis:
 * a second pepper re-HMACs the pid (PostHog's id joins to nothing in Postgres), rows wait out a
 * ~24h delay, timestamps are day-truncated on top of the stored hour truncation, and time-to-claim
 * crosses only as server-computed buckets. The k=5 views stay the gated precision path.
 */
import { createHmac } from "node:crypto"
import type { PoolClient } from "pg"

import type { Pool } from "../db/pool.js"
import { forwardedAppVersion } from "../routes/events.js"
import type { PosthogForwarder } from "./forwarder.js"

/**
 * Fail closed like ANALYTICS_PEPPER: a weak second pepper would let anyone who can read PostHog
 * brute the mapping back to stored pids. Absent = the paylink copy is off (the passthrough
 * forwarder is unaffected).
 */
export function resolvePosthogPaylinkPepper(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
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
}

export const PAYLINK_FORWARD_INTERVAL_MS = 60 * 60 * 1000
export const PAYLINK_FORWARD_BATCH = 500
// Backstop on batches per run; the real bound is the forwarder's live free room — each batch is
// sized to it (flushing first when tight), so the cursor never advances over a copy the shared
// queue had no room to hold. A backlog beyond one run drains across subsequent hourly runs.
const MAX_BATCHES_PER_RUN = 20

/**
 * Ship matured rows (batched, up to MAX_BATCHES_PER_RUN per call) and advance the cursor.
 * Returns rows processed, including pre-release rows excluded from production. Never throws — a failed run leaves the cursor put and the next tick
 * retries.
 *
 * Concurrency and ordering are handled inside one transaction: an advisory xact lock makes the
 * job single-owner across API replicas (a second replica's tick returns without work instead of
 * duplicating sends or racing the cursor), and rows are processed as a contiguous id prefix —
 * the scan stops at the first row younger than the delay, so a row whose transaction-start
 * timestamp lags its id (ids and `now()` are not jointly monotonic under concurrency) is waited
 * for, never skipped. The cursor only ever moves forward.
 */
export async function forwardPaylinkEvents(
  pool: Pool,
  posthog: PosthogForwarder,
  paylinkPepper: string,
): Promise<number> {
  let client: PoolClient | undefined
  try {
    client = await pool.connect()
    await client.query("BEGIN")
    const lock = await client.query(
      `SELECT pg_try_advisory_xact_lock(hashtext('posthog_paylink_forward')) AS locked`,
    )
    if (!lock.rows[0]?.locked) {
      await client.query("ROLLBACK")
      return 0
    }

    let total = 0
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
      // Size the batch to the forwarder's free room (the queue is shared with /events
      // passthrough traffic); flush first when tight. Without this, capture() would evict the
      // oldest entries while the cursor advances past the evicted copies.
      let room = posthog.available()
      if (room < PAYLINK_FORWARD_BATCH) {
        await posthog.flush()
        room = posthog.available()
      }
      if (room <= 0) break
      const limit = Math.min(room, PAYLINK_FORWARD_BATCH)
      const { rows } = (await client.query(
        `SELECT e.id, e.paylink_pid, e.stage, e.flavor, e.amount_bucket, e.app_version, e.ts_hour,
                e.ts_hour <= now() - interval '24 hours' AS mature,
                CASE WHEN e.stage = 'claimed' THEN
                  (SELECT extract(epoch FROM (e.ts_hour - min(c.ts_hour)))
                   FROM paylink_events c
                   WHERE c.paylink_pid = e.paylink_pid AND c.stage = 'created')
                END AS claim_delta_s
         FROM paylink_events e
         WHERE e.id > (SELECT last_forwarded_id FROM posthog_paylink_cursor)
         ORDER BY e.id
         LIMIT $1`,
        [limit],
      )) as { rows: (ForwardableRow & { mature: boolean })[] }

      let forwarded = 0
      for (const row of rows) {
        if (!row.mature) break
        // Day truncation: the stored hour never reaches PostHog.
        const day = new Date(row.ts_hour)
        day.setUTCHours(0, 0, 0, 0)
        const delta = row.claim_delta_s === null ? null : Number(row.claim_delta_s)
        // Same server-owned allowlist as /events: ingest admits arbitrary version strings
        // (hex-address shapes included); anything outside the allowlist drops entirely.
        const appVersion = forwardedAppVersion(row.app_version ?? undefined)
        // Atomic admission: the room pre-check is only a sizing hint (captures from /events can
        // land mid-query), so the queue's own verdict decides — the cursor advances exactly over
        // the accepted contiguous prefix.
        const admitted = posthog.tryCapture({
          event: "paylink_funnel",
          distinctId: createHmac("sha256", paylinkPepper)
            .update(row.paylink_pid)
            .digest("hex")
            .slice(0, 32),
          timestamp: day.toISOString(),
          occurredAt: row.ts_hour.toISOString(),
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
        })
        if (!admitted) break
        forwarded++
      }

      if (forwarded > 0) {
        await client.query(
          `UPDATE posthog_paylink_cursor
           SET last_forwarded_id = GREATEST(last_forwarded_id, $1)`,
          [rows[forwarded - 1].id],
        )
      }
      total += forwarded
      // A short batch means the backlog is drained, the prefix hit an immature row, or the
      // queue refused admission — all reasons to stop; the next run resumes from the cursor.
      if (forwarded < limit) break
    }
    await client.query("COMMIT")
    return total
  } catch (err) {
    await client?.query("ROLLBACK").catch(() => {})
    // pg error code only — never row contents.
    console.error("[posthog-paylink] forward failed:", (err as { code?: string }).code ?? "unknown")
    return 0
  } finally {
    client?.release()
  }
}

/**
 * Hourly job; returns an async stopper. First run is immediate so a restart never re-waits an
 * hour. The stopper settles the in-flight run before resolving, so a shutdown can drain this
 * job's captures into the forwarder BEFORE flushing it — otherwise rows the cursor has already
 * passed could die in the queue.
 */
export function startPaylinkForwardJob(
  pool: Pool,
  posthog: PosthogForwarder,
  paylinkPepper: string,
): () => Promise<void> {
  let active: Promise<unknown> = Promise.resolve()
  const tick = () => {
    active = forwardPaylinkEvents(pool, posthog, paylinkPepper)
  }
  tick()
  const timer = setInterval(tick, PAYLINK_FORWARD_INTERVAL_MS)
  timer.unref?.()
  return async () => {
    clearInterval(timer)
    await active.catch(() => {})
  }
}
