import { Redis } from "ioredis"

/** Per-request budget for both the connection handshake and the command itself. */
const TIMEOUT_MS = 1000

/**
 * A client of the fleet's Redis that fails fast: a command fails at once instead of queueing while the connection is
 * down (the ioredis offline-queue and retry defaults would stall requests into the upstream timeout while pinning
 * concurrency slots). Keys take `namespace` as a prefix.
 */
export function connectRedis(redisUrl: string, namespace?: string): Redis {
  const redis = new Redis(redisUrl, {
    enableOfflineQueue: false,
    ...(namespace ? { keyPrefix: `${namespace}:` } : {}),
    commandTimeout: TIMEOUT_MS,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  })
  // Connection errors surface as rejected commands; an unhandled 'error' event would crash the process.
  redis.on("error", () => {})
  return redis
}

/**
 * Bounded wait for the handshake: with the offline queue disabled a command issued mid-connect fails outright, which
 * would fail every cold start's first command; the bound keeps a cache outage from pinning a concurrency slot.
 */
export function whenReady(redis: Redis): Promise<void> {
  if (redis.status === "ready") {
    return Promise.resolve()
  }
  if (redis.status === "end") {
    return Promise.reject(new Error("redis connection is closed"))
  }
  return new Promise<void>((resolve, reject) => {
    const done = (err?: Error) => {
      clearTimeout(timer)
      redis.off("ready", onReady)
      redis.off("error", onError)
      err ? reject(err) : resolve()
    }
    const onReady = () => done()
    const onError = (err: Error) => done(err)
    const timer = setTimeout(() => done(new Error("redis connect timed out")), TIMEOUT_MS)
    redis.once("ready", onReady)
    redis.once("error", onError)
  })
}
