import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"

import { MemoryHandoverCache, RedisHandoverCache, createHandoverCache } from "./handover_cache.js"

// Needs a live Redis/Valkey, as rate_limiter.test.ts does. Skipped when OXIDE_TEST_REDIS_URL is unset.
const REDIS_URL = process.env.OXIDE_TEST_REDIS_URL

const HANDOVER = Uint8Array.from(randomBytes(1714))

;(REDIS_URL ? describe : describe.skip)("RedisHandoverCache", () => {
  it("shares handovers within a namespace and keeps other namespaces apart", async () => {
    const namespace = `handovers-${randomBytes(6).toString("hex")}`
    const caches = [namespace, namespace, `${namespace}-other`].map(
      (name) => new RedisHandoverCache(REDIS_URL!, name),
    )
    try {
      await caches[0]!.set("account", HANDOVER)
      const read = await Promise.all(caches.map((cache) => cache.get("account")))
      expect(read.map((bytes) => bytes && Uint8Array.from(bytes))).toEqual([
        HANDOVER,
        HANDOVER,
        undefined,
      ])
    } finally {
      caches.forEach((cache) => cache.close())
    }
  })
})

describe("RedisHandoverCache failure semantics", () => {
  it("rejects when the store is unreachable", async () => {
    // Nothing listens on port 1; the caller reads L1 instead.
    const cache = new RedisHandoverCache("redis://127.0.0.1:1")
    try {
      await expect(cache.get("account")).rejects.toThrow()
      await expect(cache.set("account", HANDOVER)).rejects.toThrow()
    } finally {
      cache.close()
    }
  })
})

describe("createHandoverCache", () => {
  it("keeps handovers in process for `memory:`", async () => {
    const cache = createHandoverCache("memory:")
    expect(cache).toBeInstanceOf(MemoryHandoverCache)
    await cache.set("account", HANDOVER)
    expect(await cache.get("account")).toEqual(HANDOVER)
  })
})
