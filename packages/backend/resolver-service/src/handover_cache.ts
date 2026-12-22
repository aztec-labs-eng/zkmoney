import type { Redis } from "ioredis"

import { MEMORY_RATE_LIMITER_URL } from "./memory_rate_limiter.js"
import { connectRedis, whenReady } from "./redis_client.js"

/** How long the fleet keeps a handover after a resolve read it. */
const HANDOVER_TTL_MS = 86_400_000

/**
 * The resolver shared secret handovers the gateway read off L1, so a name's later resolves skip the log query. A handover is
 * public: only the operator's key opens it.
 */
export interface HandoverCache {
  get(key: string): Promise<Uint8Array | undefined>
  set(key: string, handover: Uint8Array): Promise<void>
  close(): void
}

/** An in-process {@link HandoverCache}, for a resolver that runs alone (`OXIDE_RESOLVER_REDIS_URL=memory:`). */
export class MemoryHandoverCache implements HandoverCache {
  private readonly handovers = new Map<string, Uint8Array>()

  get(key: string): Promise<Uint8Array | undefined> {
    return Promise.resolve(this.handovers.get(key))
  }

  set(key: string, handover: Uint8Array): Promise<void> {
    this.handovers.set(key, handover)
    return Promise.resolve()
  }

  close(): void {}
}

/** The fleet's {@link HandoverCache}, in the Redis that holds the rate limits, with a TTL on each handover. */
export class RedisHandoverCache implements HandoverCache {
  private readonly redis: Redis

  constructor(redisUrl: string, namespace?: string) {
    this.redis = connectRedis(redisUrl, namespace)
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    await whenReady(this.redis)
    return (await this.redis.getBuffer(`handover:${key}`)) ?? undefined
  }

  async set(key: string, handover: Uint8Array): Promise<void> {
    await whenReady(this.redis)
    await this.redis.set(`handover:${key}`, Buffer.from(handover), "PX", HANDOVER_TTL_MS)
  }

  close(): void {
    this.redis.disconnect()
  }
}

/** The cache `redisUrl` names: in-process for `memory:`, else the fleet's Redis. */
export function createHandoverCache(redisUrl: string, namespace?: string): HandoverCache {
  return redisUrl === MEMORY_RATE_LIMITER_URL
    ? new MemoryHandoverCache()
    : new RedisHandoverCache(redisUrl, namespace)
}
