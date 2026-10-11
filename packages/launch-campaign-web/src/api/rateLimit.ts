// Fixed-window per-IP rate limiting for the public surface, following account-service's
// `PgRateLimitStore`: counters live in the database so every Lambda container enforces one shared
// budget, keys are stored only as a keyed hash, and lapsed rows are reclaimed in bounded batches.
// An IPv6 client is charged per /64 (`rateLimitSubject`), so switching address does not reset it.
// The middleware itself is hand-rolled because express-rate-limit cannot run in a Hono app.
//
// A request is let through whenever the limiter cannot answer: the address is unknown (the deployed
// runtime always has one; a direct app.fetch in a test has no socket to read), or the counter store
// is unreachable. Refusing traffic because a counter is unavailable would turn a storage blip into
// an outage.

import { createHmac } from "node:crypto"
import { rateLimitSubject } from "@obsidion/core/rate-limit"
import type { Context, MiddlewareHandler } from "hono"
import { HTTPException } from "hono/http-exception"
import { dbGet, dbRun, type Db } from "./db"

export interface RateLimitRule {
  /** Requests allowed per window, per address. */
  limit: number
  windowMs: number
}

/** Rows removed per sweep, so the statement's cost cannot grow with the backlog. */
const CLEANUP_BATCH = 5_000
const CLEANUP_INTERVAL_MS = 60_000

/** Separates namespace from key in the HMAC input; cannot occur in either. */
const HASH_SEPARATOR = " "

export interface RateLimiter {
  /** Middleware enforcing `rule` in its own namespace, so one route's flood never spends
   * another's budget. */
  limit(namespace: string, rule: RateLimitRule): MiddlewareHandler
}

function tooManyRequests(retryAfterSec: number): HTTPException {
  return new HTTPException(429, {
    res: Response.json(
      { statusCode: 429, statusMessage: "Too Many Requests" },
      { status: 429, headers: { "retry-after": String(retryAfterSec) } },
    ),
  })
}

/**
 * `pepper` keys the stored digests. Client addresses are written on nearly every request, and an
 * unkeyed digest of an IPv4 address is brute-forceable; it must be the same value in every
 * container, or one client hashes differently per process and the shared counters come apart.
 */
export function createRateLimiter(
  db: Db,
  pepper: string,
  addressOf: (c: Context) => string | null,
  now: () => number = Date.now,
): RateLimiter {
  let sweptAt = 0

  const keyHash = (namespace: string, address: string): string =>
    createHmac("sha256", pepper)
      .update(namespace)
      .update(HASH_SEPARATOR)
      .update(address)
      .digest("hex")

  /** Deletes a batch of lapsed rows, oldest first: bounded per sweep, so sustained churn above the
   * batch size drains over several passes rather than in one. */
  async function sweep(at: number): Promise<void> {
    if (at - sweptAt < CLEANUP_INTERVAL_MS) return
    sweptAt = at
    await dbRun(
      db,
      `delete from "rate_limit_counters"
        where ("namespace", "key_hash") in (
          select "namespace", "key_hash" from "rate_limit_counters"
           where "expires_at" <= ? order by "expires_at" limit ?
        )`,
      [new Date(at).toISOString(), CLEANUP_BATCH],
    )
  }

  /**
   * Counts one request against its window. The upsert both opens a lapsed window and increments a
   * live one, so concurrent requests on one address cannot read-then-write their way past the
   * limit.
   */
  async function consume(
    namespace: string,
    address: string,
    rule: RateLimitRule,
    at: number,
  ): Promise<{ hits: number; expiresAt: string }> {
    const nowIso = new Date(at).toISOString()
    const opensIso = new Date(at + rule.windowMs).toISOString()
    const row = await dbGet<{ hits: number; expiresAt: string }>(
      db,
      `insert into "rate_limit_counters" ("namespace", "key_hash", "hits", "expires_at")
       values (?, ?, 1, ?)
       on conflict ("namespace", "key_hash") do update
         set "hits" = case when "rate_limit_counters"."expires_at" <= ?
                           then 1 else "rate_limit_counters"."hits" + 1 end,
             "expires_at" = case when "rate_limit_counters"."expires_at" <= ?
                                 then ? else "rate_limit_counters"."expires_at" end
       returning "hits", "expires_at" as "expiresAt"`,
      [namespace, keyHash(namespace, address), opensIso, nowIso, nowIso, opensIso],
    )
    return row ?? { hits: 1, expiresAt: opensIso }
  }

  return {
    limit(namespace, rule) {
      return async (c, next) => {
        const address = addressOf(c)
        if (!address) return next()
        const at = now()
        // Only the store call fails open; a throw from anything below would be a bug in here, and
        // swallowing it would disable the limiter silently.
        let counted: { hits: number; expiresAt: string } | null = null
        try {
          counted = await consume(namespace, rateLimitSubject(address), rule, at)
          await sweep(at)
        } catch (err) {
          console.error("[rateLimit] counter unavailable, letting the request through:", err)
        }
        if (!counted) return next()
        const resetSec = Math.max(0, Math.ceil((Date.parse(counted.expiresAt) - at) / 1000))
        c.header("RateLimit-Limit", String(rule.limit))
        c.header("RateLimit-Remaining", String(Math.max(0, rule.limit - counted.hits)))
        c.header("RateLimit-Reset", String(resetSec))
        if (counted.hits > rule.limit) throw tooManyRequests(Math.max(1, resetSec))
        return next()
      }
    },
  }
}
