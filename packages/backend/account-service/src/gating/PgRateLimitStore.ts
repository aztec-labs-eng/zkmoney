/**
 * Postgres-backed `Store` for express-rate-limit: limiter counts are shared across replicas, so
 * N of them enforce one budget.
 *
 * Three invariants the library will NOT enforce — it catches its own validation failures and only
 * `console.error`s them, so getting these wrong ships silently:
 *   - one Store object per limiter (never reuse one across `rateLimit()` calls),
 *   - a distinct `prefix` per Store, or the double-count check misfires where two limiters stack,
 *   - `totalHits >= 1` and a real future `resetTime`.
 *
 * Keys are stored as HMAC(pepper, key), never in the clear: they are client identifiers and this
 * table is written on nearly every request. The pepper must be a configured secret shared by every
 * replica — a per-process value gives each one different hashes for the same client, which
 * un-shares the counters.
 */

import { createHmac, timingSafeEqual } from "crypto"
import type { Pool } from "pg"
import type { Store, IncrementResponse } from "express-rate-limit"

import { rollbackQuietly } from "../db/rollbackQuietly.js"

/** Rows removed per sweep, so the statement's cost cannot grow with the backlog. */
const CLEANUP_BATCH = 5_000
const CLEANUP_INTERVAL_MS = 60_000

/** Separates namespace from key in the HMAC input; cannot occur in either. */
const HASH_SEPARATOR = Buffer.from([0])

/** A budget `chargeOnce` counts against: at most `max` charges to `key` per window. */
export interface OnceBudget {
  namespace: string
  key: string
  max: number
  windowMs: number
}

/** Whether `chargeOnce` admitted the request, and when a refusal's window ends. */
export type OnceCharge = { admitted: true } | { admitted: false; resetTime: Date }

export interface RateLimitStoreDeps {
  pool: Pool
  /** Shared secret; without it a stored digest of an IPv4 address is brute-forceable. */
  pepper: string
}

/**
 * Owns the pool-facing SQL and the reclamation timer. `namespaced()` mints the per-limiter Store
 * objects; this class is never handed to `rateLimit()` directly.
 */
export class PgRateLimitStore {
  private readonly pool: Pool
  private readonly pepper: string
  private cleanupTimer?: NodeJS.Timeout

  constructor(deps: RateLimitStoreDeps) {
    if (!deps.pepper) {
      throw new Error(
        "ACCOUNT_RATE_LIMIT_PEPPER is required — limiter keys are client identifiers and are " +
          "stored only as a keyed hash; an unkeyed digest of an IPv4 address is reversible",
      )
    }
    this.pool = deps.pool
    this.pepper = deps.pepper
  }

  /** A Store bound to one limiter. Distinct object + distinct prefix are both load-bearing. */
  namespaced(namespace: string, windowMs: number): Store {
    return {
      prefix: `${namespace}:`,
      increment: (key) => this.increment(namespace, key, windowMs),
      decrement: (key) => this.decrement(namespace, key),
      resetKey: (key) => this.resetKey(namespace, key),
    } satisfies Store
  }

  /** Start the reclamation sweep. Unref'd so it never holds the process open. */
  startCleanup(intervalMs = CLEANUP_INTERVAL_MS): void {
    if (this.cleanupTimer) return
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired().catch((err) => {
        console.error("[rateLimit] cleanup failed:", err)
      })
    }, intervalMs)
    this.cleanupTimer.unref()
  }

  async shutdown(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = undefined
    }
  }

  /**
   * Delete a batch of lapsed rows, oldest first. Bounded per sweep, so sustained churn above the
   * batch size drains over several passes rather than in one — retention is bounded, not exactly
   * one window. `SKIP LOCKED` keeps a sweep from blocking concurrent increments.
   */
  async cleanupExpired(limit = CLEANUP_BATCH): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM rate_limit_counters c
        USING (
          SELECT namespace, key_hash FROM rate_limit_counters
           WHERE expires_at <= now()
           ORDER BY expires_at
           LIMIT $1
           FOR UPDATE SKIP LOCKED
        ) victim
        WHERE c.namespace = victim.namespace AND c.key_hash = victim.key_hash`,
      [limit],
    )
    return result.rowCount ?? 0
  }

  private hash(namespace: string, key: string): Buffer {
    return createHmac("sha256", this.pepper)
      .update(namespace)
      .update(HASH_SEPARATOR)
      .update(key)
      .digest()
  }

  private async increment(
    namespace: string,
    key: string,
    windowMs: number,
    connection: Pick<Pool, "query"> = this.pool,
  ): Promise<IncrementResponse> {
    const { rows } = await connection.query(
      `INSERT INTO rate_limit_counters AS c (namespace, key_hash, hits, expires_at)
       VALUES ($1, $2, 1, now() + make_interval(secs => $3))
       ON CONFLICT (namespace, key_hash) DO UPDATE
         SET hits       = CASE WHEN c.expires_at <= now() THEN 1 ELSE c.hits + 1 END,
             expires_at = CASE WHEN c.expires_at <= now()
                               THEN now() + make_interval(secs => $3)
                               ELSE c.expires_at END
       RETURNING hits, EXTRACT(EPOCH FROM (expires_at - now())) AS remaining_seconds`,
      [namespace, this.hash(namespace, key), windowMs / 1000],
    )
    const row = rows[0] as { hits: number; remaining_seconds: string }
    // resetTime rides the PROCESS clock: the library reports the header as
    // `resetTime - Date.now()`, so a database timestamp would make every Retry-After a measure of
    // clock skew between the task and RDS. The window itself stays DB-authoritative.
    const remainingMs = Math.max(0, Number(row.remaining_seconds) * 1000)
    return { totalHits: row.hits, resetTime: new Date(Date.now() + remainingMs) }
  }

  /**
   * Claim a key for one window, answering whether THIS call took it. One statement, so two
   * concurrent requests for the same key cannot both come away believing they were first and each
   * spend a slot on one name. A claim whose window has lapsed is taken again on a fresh window.
   */
  async claim(
    namespace: string,
    key: string,
    windowMs: number,
    connection: Pick<Pool, "query"> = this.pool,
  ): Promise<boolean> {
    const { rowCount } = await connection.query(
      `INSERT INTO rate_limit_counters (namespace, key_hash, hits, expires_at)
       VALUES ($1, $2, 1, statement_timestamp() + make_interval(secs => $3))
       ON CONFLICT (namespace, key_hash) DO UPDATE
         SET hits = 1, expires_at = EXCLUDED.expires_at
       WHERE rate_limit_counters.expires_at <= statement_timestamp()
       RETURNING 1`,
      [namespace, this.hash(namespace, key), windowMs / 1000],
    )
    return (rowCount ?? 0) > 0
  }

  /**
   * Charge `budget` once per claim key: a request whose claim is live rides free, and one that
   * takes the claim is counted against the budget. Claim and count commit together, and only when
   * the budget admits the request. A refused claim is rolled back, never released after the fact,
   * so it is never visible: a concurrent request for the same claim waits on the uncommitted row,
   * then rides free on an admitted claim or takes the claim and is counted itself.
   */
  async chargeOnce(
    budget: OnceBudget,
    claim: { namespace: string; key: string },
  ): Promise<OnceCharge> {
    const client = await this.pool.connect()
    // A dead checked-out connection emits `error`; unheard, that crashes the process.
    let connErrored = false
    const onConnError = () => {
      connErrored = true
    }
    client.on("error", onConnError)
    let rollbackFailed = false
    try {
      await client.query("BEGIN")
      if (!(await this.claim(claim.namespace, claim.key, budget.windowMs, client))) {
        await client.query("COMMIT")
        return { admitted: true }
      }
      const { totalHits, resetTime } = await this.increment(
        budget.namespace,
        budget.key,
        budget.windowMs,
        client,
      )
      if (totalHits > budget.max) {
        rollbackFailed = !(await rollbackQuietly(client))
        return { admitted: false, resetTime: resetTime ?? new Date(Date.now() + budget.windowMs) }
      }
      await client.query("COMMIT")
      return { admitted: true }
    } catch (err) {
      rollbackFailed = !(await rollbackQuietly(client))
      throw err
    } finally {
      client.removeListener("error", onConnError)
      // Destroy on teardown failure only, never on the thrown value, which may be falsy.
      client.release(rollbackFailed || connErrored ? true : undefined)
    }
  }

  private async decrement(namespace: string, key: string): Promise<void> {
    await this.pool.query(
      `UPDATE rate_limit_counters SET hits = GREATEST(hits - 1, 0)
        WHERE namespace = $1 AND key_hash = $2 AND expires_at > now()`,
      [namespace, this.hash(namespace, key)],
    )
  }

  private async resetKey(namespace: string, key: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM rate_limit_counters WHERE namespace = $1 AND key_hash = $2`,
      [namespace, this.hash(namespace, key)],
    )
  }

  /** Test seam: proves the stored digest is keyed, without exposing the pepper. */
  hashesTo(namespace: string, key: string, digest: Buffer): boolean {
    const own = this.hash(namespace, key)
    return own.length === digest.length && timingSafeEqual(own, digest)
  }
}
