import { Redis } from 'ioredis';

import type { RateLimiter } from './rate_limiter.js';

const MS_PER_HOUR = 3_600_000;

const KEY_TTL_MS = 3_700_000;

const TIMEOUT_MS = 1000;

const TOKEN_BUCKET_LUA = `
local cap = tonumber(ARGV[1])
local now = tonumber(ARGV[2])
local state = redis.call('HMGET', KEYS[1], 'r', 't')
local remaining = cap
local last = now
if state[1] then
  remaining = tonumber(state[1])
  last = tonumber(state[2])
end
remaining = math.min(cap, remaining + math.max(0, now - last) * cap / ${MS_PER_HOUR})
local allowed = 0
if remaining >= 1 then
  remaining = remaining - 1
  allowed = 1
end
redis.call('HSET', KEYS[1], 'r', remaining, 't', now)
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]))
return allowed
`;

type RateLimitClient = Redis & {
  oxideRateLimit(key: string, capacity: number, nowMs: number, ttlMs: number): Promise<number>;
};

export class RedisRateLimiter implements RateLimiter {
  private readonly redis: RateLimitClient;

  constructor(
    private readonly requestsPerHour: number,
    redisUrl: string,
    private readonly now: () => number = () => Date.now(),
    namespace?: string,
  ) {
    this.redis = new Redis(redisUrl, {
      enableOfflineQueue: false,
      ...(namespace ? { keyPrefix: `${namespace}:` } : {}),
      commandTimeout: TIMEOUT_MS,
      maxRetriesPerRequest: 1,
      retryStrategy: times => Math.min(times * 500, 5000),
    }) as RateLimitClient;
    this.redis.defineCommand('oxideRateLimit', { numberOfKeys: 1, lua: TOKEN_BUCKET_LUA });
    this.redis.on('error', () => {});
  }

  #ready(): Promise<void> {
    if (this.redis.status === 'ready') {
      return Promise.resolve();
    }
    if (this.redis.status === 'end') {
      return Promise.reject(new Error('rate limiter connection is closed'));
    }
    return new Promise<void>((resolve, reject) => {
      const done = (err?: Error) => {
        clearTimeout(timer);
        this.redis.off('ready', onReady);
        this.redis.off('error', onError);
        err ? reject(err) : resolve();
      };
      const onReady = () => done();
      const onError = (err: Error) => done(err);
      const timer = setTimeout(() => done(new Error('rate limiter connect timed out')), TIMEOUT_MS);
      this.redis.once('ready', onReady);
      this.redis.once('error', onError);
    });
  }

  async allow(clientIp: string, nameHash: string): Promise<boolean> {
    await this.#ready();
    const key = `rl:${clientIp}:${nameHash}`;
    return (await this.redis.oxideRateLimit(key, this.requestsPerHour, this.now(), KEY_TTL_MS)) === 1;
  }

  close(): void {
    this.redis.disconnect();
  }
}
