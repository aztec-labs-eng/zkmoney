/**
 * Per-userOpHash memoization for `POST /bundler/receipt` — see the account-service README for
 * why this route in particular is bounded this way.
 *
 * The invariants worth stating here: a landed receipt is final, so it is answered from memory
 * until evicted; "not included yet" carries a short TTL; an unsettled lookup is shared, but only
 * for a bounded stretch, because nothing upstream guarantees it ever settles.
 */

import type { Hex } from "viem"

import type { BundlerService, UserOpReceipt } from "./bundler_service.js"

/**
 * How long "not included yet" is reused. Above the client's poll interval, so this is what sets a
 * pending op's upstream rate — polling faster buys no fresher answer and no extra spend.
 */
const ABSENT_TTL_MS = 2_000

/**
 * How long callers keep sharing one unsettled lookup. Past this a new caller starts its own,
 * so a hung upstream degrades to the un-cached behavior instead of pinning the hash forever.
 */
const IN_FLIGHT_MAX_MS = 10_000

/** Bounds the map; settled entries are evicted oldest-first. */
const MAX_ENTRIES = 1_000

type Entry = {
  promise: Promise<UserOpReceipt | null>
  state: "pending" | "landed" | "absent"
  /** Insert time while pending, settle time thereafter. */
  at: number
}

export interface ReceiptCacheOptions {
  absentTtlMs?: number
  inFlightMaxMs?: number
  maxEntries?: number
}

/**
 * Wrap a bundler so receipt lookups are memoized. Every other method delegates untouched —
 * bundling and hashing are per-op and must never be served from cache.
 */
export function withReceiptCache(
  inner: BundlerService,
  opts: ReceiptCacheOptions = {},
): BundlerService {
  const absentTtlMs = opts.absentTtlMs ?? ABSENT_TTL_MS
  const inFlightMaxMs = opts.inFlightMaxMs ?? IN_FLIGHT_MAX_MS
  const maxEntries = opts.maxEntries ?? MAX_ENTRIES
  const cache = new Map<string, Entry>()

  const usable = (entry: Entry, now: number): boolean => {
    if (entry.state === "landed") return true
    const age = now - entry.at
    return entry.state === "pending" ? age < inFlightMaxMs : age < absentTtlMs
  }

  /**
   * Make room without disturbing a lookup someone is still waiting on. If every entry is in
   * flight there is nothing safe to drop, so the map is allowed over its bound rather than
   * breaking the shared-lookup guarantee — concurrent lookups are bounded by the route limiter.
   */
  const evictOne = (): void => {
    for (const [key, entry] of cache) {
      if (entry.state !== "pending") {
        cache.delete(key)
        return
      }
    }
  }

  return {
    getInfo: () => inner.getInfo(),
    userOpHash: (op) => inner.userOpHash(op),
    bundle: (op) => inner.bundle(op),

    getReceipt(userOpHash: Hex): Promise<UserOpReceipt | null> {
      // One casing per op: the route accepts mixed-case hex, and looking up under a different
      // spelling than we cache under would let one caller's miss answer for everyone else.
      const key = userOpHash.toLowerCase() as Hex
      const now = Date.now()
      const hit = cache.get(key)
      if (hit && usable(hit, now)) return hit.promise

      const entry: Entry = { promise: inner.getReceipt(key), state: "pending", at: now }
      if (!cache.has(key) && cache.size >= maxEntries) evictOne()
      cache.set(key, entry)

      entry.promise.then(
        (receipt) => {
          entry.state = receipt ? "landed" : "absent"
          entry.at = Date.now()
        },
        () => {
          // A failed lookup is not an answer — evict so the next caller retries upstream
          // instead of inheriting the rejection for the life of the entry.
          if (cache.get(key) === entry) cache.delete(key)
        },
      )
      return entry.promise
    },
  }
}
