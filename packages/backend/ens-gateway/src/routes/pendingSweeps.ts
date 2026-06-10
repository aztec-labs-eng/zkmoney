/**
 * Pending Sweeps Feed
 *
 * GET /pending-sweeps
 *
 * The unswept-address registry, projected to the **public sweep params only**.
 * This is how a (privacy-blind) sweeper learns its work set without the gateway
 * dispatching to it — see docs/proposals/decentralized-relayer.md §5, §9.1.
 *
 * PRIVACY (proposal §14): a sweep needs only `(salt, recipientHash,
 * refundAddress)` — all public-by-construction. It needs NONE of the
 * privacy-sensitive fields on StealthAddressRecord (`sharedSecret`,
 * `recipient`, `nonce`, `ephemeralPublicKey`, `username`, funding details) —
 * the deanonymisation set (stealth-bridge.md §7.2). This builds an explicit
 * allowlist projection and MUST NOT spread the record.
 *
 * CACHING: the response is global (no per-caller params), slow-changing (moves
 * only when a deposit is minted/swept) and staleness-tolerant (sweepers detect
 * funding via on-chain events; the feed is just membership refresh). So it's
 * cached hard: an in-process single-flight TTL cache collapses N relayer polls
 * per window to ONE `getPendingAddresses` query (no origin stampede on cache
 * expiry), and `Cache-Control: public` lets CloudFront serve the other N−1 at
 * the edge. TTL ≤ the relayers' reconcile interval.
 *
 * FORWARD-COMPAT (§9.1): each entry carries `resolver` + `signature` so the feed
 * shape already matches a federation of per-resolver subsets.
 */

import { Router, type Request, type Response } from "express"

import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"

/** A single unswept-address intent — the complete, closed set a sweeper needs. */
export interface PendingSweepIntent {
  resolver: `0x${string}`
  depositAddress: `0x${string}`
  salt: `0x${string}`
  recipientHash: `0x${string}`
  refundAddress: `0x${string}`
  signature: string
}

export interface PendingSweepsOptions {
  /**
   * Response cache TTL (ms). Collapses concurrent / repeated polls to one DB
   * query (single-flight) and drives the `Cache-Control` max-age for CloudFront.
   * 0 disables caching (used in tests). Default 2000.
   */
  cacheTtlMs?: number
}

/**
 * Memoize an async load for `ttlMs` with single-flight: concurrent callers on a
 * cache miss share one in-flight call, so the origin does the work once per
 * window regardless of caller count. `ttlMs <= 0` disables caching.
 */
export function cachedLoader<T>(
  load: () => Promise<T>,
  ttlMs: number,
  now: () => number = Date.now,
): () => Promise<T> {
  let cache: { at: number; value: T } | null = null
  let inflight: Promise<T> | null = null
  return async () => {
    if (ttlMs > 0 && cache && now() - cache.at < ttlMs) return cache.value
    if (inflight) return inflight
    inflight = load().then((value) => {
      if (ttlMs > 0) cache = { at: now(), value }
      return value
    })
    try {
      return await inflight
    } finally {
      inflight = null
    }
  }
}

export function createPendingSweepsRouter(
  config: GatewayConfig,
  stealthStore: IStealthAddressStore,
  opts: PendingSweepsOptions = {},
): Router {
  const router = Router()
  const ttlMs = opts.cacheTtlMs ?? 2000

  // Explicit allowlist projection — do NOT spread `record`.
  const load = cachedLoader(async (): Promise<{ intents: PendingSweepIntent[] }> => {
    const pending = await stealthStore.getPendingAddresses()
    return {
      intents: pending.map((record) => ({
        resolver: config.resolverAddress,
        depositAddress: record.depositAddress,
        salt: record.salt,
        recipientHash: record.recipientHash,
        refundAddress: record.refundAddress,
        signature: "",
      })),
    }
  }, ttlMs)

  router.get("/", async (_req: Request, res: Response) => {
    try {
      const body = await load()
      if (ttlMs > 0) res.set("Cache-Control", `public, max-age=${Math.ceil(ttlMs / 1000)}`)
      res.json(body)
    } catch (err) {
      console.error("[pending-sweeps] failed to load:", err)
      res.status(500).json({ error: "failed to load pending sweeps" })
    }
  })

  return router
}
