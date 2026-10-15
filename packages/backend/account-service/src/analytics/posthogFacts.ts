/**
 * Copies tag draws, referral credits, past-user claims and earned tags into PostHog as `account_*`
 * events, so the signup panels keep a source once the campaign's facts forwarder is gone. Every
 * event has one constant distinct_id, a day-truncated timestamp and a UUID keyed on its row: a
 * resent batch deduplicates, and no event joins a person.
 *
 * Each stream advances its cursor only after PostHog accepts the batch. A stream starts at its
 * first pass: older rows, the ones copied from the campaign among them, went out as campaign_*.
 */

import type { Pool, PoolClient } from "pg"

import type { IdentityHasher } from "../stores/identityHash.js"

export const FACTS_FORWARD_INTERVAL_MS = 900_000

/** Rows stamped this recently wait: one still committing must not land behind the cursor. */
export const SETTLE_MS = 600_000

const BATCH_LIMIT = 1000
const DISTINCT_ID = "account-service"
const CAMPS = new Set(["zkmoney", "invites", "paylink"])
/** Serializes passes across replicas: a stream another replica holds is left to it. */
const LOCK_KEY = 727_029

/** Each query yields `id`, `ts` and `camp`. */
const STREAMS = [
  {
    name: "tag_drawn",
    event: "account_tag_drawn",
    rows: `SELECT id::text AS id, created_at AS ts, NULL::text AS camp
             FROM name_grants WHERE kind = 'drawn'`,
  },
  {
    name: "referral_credited",
    event: "account_referral_credited",
    rows: `SELECT invited_subject AS id, credited_at AS ts, NULL::text AS camp
             FROM referrals WHERE credited_at IS NOT NULL`,
  },
  {
    // A claim copied from the campaign has no root.
    name: "past_user_claimed",
    event: "account_past_user_claimed",
    rows: `SELECT category || ':' || encode(nullifier, 'hex') AS id, created_at AS ts, NULL::text AS camp
             FROM eligibility_claims WHERE merkle_root IS NOT NULL`,
  },
  {
    name: "tag_earned",
    event: "account_tag_earned",
    rows: `SELECT subject AS id, granted_at AS ts, camp FROM entitlements`,
  },
]

export interface FactEvent {
  event: string
  uuid: string
  timestamp: string
  properties: Record<string, string>
}

export type FactsSender = (events: FactEvent[]) => Promise<void>

/** Null without a capture key for this tier, which turns forwarding off. */
export function posthogFactsSender(env: NodeJS.ProcessEnv = process.env): FactsSender | null {
  const production = env.OBSIDION_TIER === "prod"
  const key = (production ? env.POSTHOG_PRODUCTION_API_KEY : env.POSTHOG_STAGING_API_KEY)?.trim()
  if (!key) return null
  const host = (env.POSTHOG_HOST?.trim() || "https://us.i.posthog.com").replace(/\/$/, "")
  const environment = production ? "production" : "staging"
  return async (events) => {
    // A followed redirect can turn the POST into a GET that still answers 200.
    const res = await fetch(`${host}/batch/`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        batch: events.map((e) => ({
          event: e.event,
          uuid: e.uuid,
          distinct_id: DISTINCT_ID,
          timestamp: e.timestamp,
          properties: {
            ...e.properties,
            metrics_environment: environment,
            $process_person_profile: false,
            $geoip_disable: true,
          },
        })),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`posthog batch failed: ${res.status}`)
    const body = (await res.json().catch(() => null)) as { status?: unknown } | null
    if (body?.status !== 1 && body?.status !== "Ok")
      throw new Error("posthog batch not acknowledged")
  }
}

/** HMAC of the stream and row id, laid out as an RFC 9562 version 8 UUID. */
function factUuid(hasher: IdentityHasher, stream: string, id: string): string {
  const b = hasher.hash("posthog:fact-uuid", Buffer.from(`${stream}\n${id}`)).subarray(0, 16)
  b[6] = (b[6]! & 0x0f) | 0x80
  b[8] = (b[8]! & 0x3f) | 0x80
  const hex = b.toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20,
  )}-${hex.slice(20)}`
}

/** One pass over every stream; returns the events sent per stream. A failed stream keeps its
 * cursor and the rest still run; the pass then throws, naming it. */
export async function forwardFacts(
  pool: Pool,
  send: FactsSender,
  hasher: IdentityHasher,
  now: number = Date.now(),
): Promise<Record<string, number>> {
  const settled = new Date(now - SETTLE_MS)
  const sent: Record<string, number> = {}
  const failed: string[] = []
  for (const stream of STREAMS) {
    let client: PoolClient | undefined
    try {
      client = await pool.connect()
      await client.query("BEGIN")
      const lock = await client.query<{ held: boolean }>(
        "SELECT pg_try_advisory_xact_lock($1) AS held",
        [LOCK_KEY],
      )
      if (!lock.rows[0]!.held) {
        await client.query("ROLLBACK")
        sent[stream.name] = 0
        continue
      }
      const cursor = await client.query<{ last_ts: string; last_id: string }>(
        `SELECT last_ts::text, last_id FROM posthog_facts_cursor WHERE stream = $1`,
        [stream.name],
      )
      if (!cursor.rows[0]) {
        await client.query(
          `INSERT INTO posthog_facts_cursor (stream, last_ts, last_id) VALUES ($1, $2, '')`,
          [stream.name, settled],
        )
        sent[stream.name] = 0
      } else {
        // The cursor keeps Postgres's microseconds as text; a JS Date would round them off and resend.
        const { rows } = await client.query<{
          id: string
          ts: Date
          key: string
          camp: string | null
        }>(
          `SELECT id, ts, ts::text AS key, camp FROM (${stream.rows}) r
            WHERE (ts, id) > ($1::timestamptz, $2::text) AND ts <= $3
            ORDER BY ts, id LIMIT $4`,
          [cursor.rows[0].last_ts, cursor.rows[0].last_id, settled, BATCH_LIMIT],
        )
        if (rows.length > 0) {
          await send(
            rows.map((r) => {
              const properties: Record<string, string> = {}
              if (r.camp && CAMPS.has(r.camp)) properties.camp = r.camp
              return {
                event: stream.event,
                uuid: factUuid(hasher, stream.name, r.id),
                timestamp: `${r.ts.toISOString().slice(0, 10)}T00:00:00.000Z`,
                properties,
              }
            }),
          )
          const last = rows[rows.length - 1]!
          await client.query(
            `UPDATE posthog_facts_cursor SET last_ts = $2, last_id = $3 WHERE stream = $1`,
            [stream.name, last.key, last.id],
          )
        }
        sent[stream.name] = rows.length
      }
      await client.query("COMMIT")
    } catch (err) {
      await client?.query("ROLLBACK").catch(() => undefined)
      failed.push(`${stream.name} (${err instanceof Error ? err.message : String(err)})`)
    } finally {
      client?.release()
    }
  }
  if (failed.length > 0) throw new Error(`facts forwarding failed for ${failed.join(", ")}`)
  return sent
}
