import { createHmac, timingSafeEqual } from "crypto"
import type { Pool } from "pg"
import type { Store, IncrementResponse } from "express-rate-limit"

const CLEANUP_BATCH = 5_000
const CLEANUP_INTERVAL_MS = 60_000

const HASH_SEPARATOR = Buffer.from([0])

export interface RateLimitStoreDeps {
  pool: Pool
  pepper: string
}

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

  namespaced(namespace: string, windowMs: number): Store {
    return {
      prefix: `${namespace}:`,
      increment: (key) => this.increment(namespace, key, windowMs),
      decrement: (key) => this.decrement(namespace, key),
      resetKey: (key) => this.resetKey(namespace, key),
    } satisfies Store
  }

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
  ): Promise<IncrementResponse> {
    const { rows } = await this.pool.query(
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
    const remainingMs = Math.max(0, Number(row.remaining_seconds) * 1000)
    return { totalHits: row.hits, resetTime: new Date(Date.now() + remainingMs) }
  }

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

  async release(namespace: string, key: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM rate_limit_counters WHERE namespace = $1 AND key_hash = $2`,
      [namespace, this.hash(namespace, key)],
    )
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

  hashesTo(namespace: string, key: string, digest: Buffer): boolean {
    const own = this.hash(namespace, key)
    return own.length === digest.length && timingSafeEqual(own, digest)
  }
}
