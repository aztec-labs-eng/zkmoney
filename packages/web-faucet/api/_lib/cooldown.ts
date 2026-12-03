import {
  DynamoDBClient,
  TransactionCanceledException,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb"

// Cooldown store. With Upstash Redis configured (env vars auto-injected by the
// Vercel marketplace integration) the limit is atomic and shared across all
// serverless instances; without it, falls back to per-instance memory (local
// dev). An attempt consumes the window at check time, so concurrent duplicates
// collapse to one drip and a failed send still burns the window. Store outages
// fail closed. The real gates for mainnet remain the whitelist and fixed
// amounts.

export class CooldownError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super(`Please wait ${retryAfterSeconds}s before requesting again`)
  }
}

let dynamodb: DynamoDBClient | undefined

async function reserveViaDynamo(keys: string[], windowSeconds: number, now: number): Promise<void> {
  const TableName = process.env.FAUCET_COOLDOWN_TABLE
  if (!TableName) throw new Error("FAUCET_COOLDOWN_TABLE is required")
  const expiresAt = now + windowSeconds * 1000
  dynamodb ??= new DynamoDBClient({})
  try {
    await dynamodb.send(new TransactWriteItemsCommand({
      TransactItems: keys.map((key) => ({
        Put: {
          TableName,
          Item: {
            key: { S: key },
            expiresAt: { N: String(expiresAt) },
            ttl: { N: String(Math.ceil(expiresAt / 1000)) },
          },
          ConditionExpression: "attribute_not_exists(#key) OR expiresAt <= :now",
          ExpressionAttributeNames: { "#key": "key" },
          ExpressionAttributeValues: { ":now": { N: String(now) } },
          ReturnValuesOnConditionCheckFailure: "ALL_OLD",
        },
      })),
    }))
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error
    const reasons = error.CancellationReasons
    if (
      !reasons?.length ||
      reasons.some((r) => r.Code !== "None" && r.Code !== "ConditionalCheckFailed")
    ) throw error
    const remaining = reasons
      .filter((r) => r.Code === "ConditionalCheckFailed")
      .map((r) => Number(r.Item?.expiresAt?.N) - now)
    if (!remaining.length || remaining.some((ms) => !Number.isFinite(ms) || ms <= 0)) throw error
    throw new CooldownError(Math.ceil(Math.max(...remaining) / 1000))
  }
}

type RedisConfig = { url: string; token: string }

function redisConfig(env: Record<string, string | undefined> = process.env): RedisConfig | null {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null
}

// Returns the largest remaining PTTL if any key is inside its window,
// otherwise stamps all keys and returns 0. Runs atomically in Redis.
const RESERVE_SCRIPT = `
for i, key in ipairs(KEYS) do
  local ttl = redis.call('PTTL', key)
  if ttl > 0 then return ttl end
end
for i, key in ipairs(KEYS) do
  redis.call('SET', key, '1', 'PX', ARGV[1])
end
return 0
`.trim()

async function reserveViaRedis(
  redis: RedisConfig,
  keys: string[],
  windowSeconds: number,
): Promise<void> {
  const response = await fetch(redis.url, {
    method: "POST",
    headers: { "Authorization": `Bearer ${redis.token}`, "Content-Type": "application/json" },
    body: JSON.stringify([
      "EVAL",
      RESERVE_SCRIPT,
      String(keys.length),
      ...keys,
      String(windowSeconds * 1000),
    ]),
  })
  if (!response.ok) throw new Error(`cooldown store unavailable: HTTP ${response.status}`)
  const data = (await response.json()) as { result?: unknown; error?: string }
  if (data.error) throw new Error(`cooldown store error: ${data.error}`)
  const remainingMs = Number(data.result)
  if (!Number.isFinite(remainingMs)) throw new Error("cooldown store returned a malformed result")
  if (remainingMs > 0) throw new CooldownError(Math.ceil(remainingMs / 1000))
}

const stamps = new Map<string, number>()
const MAX_ENTRIES = 10_000

function reserveInMemory(keys: string[], windowSeconds: number, now: number): void {
  for (const key of keys) {
    const last = stamps.get(key)
    if (last === undefined) continue
    const elapsedSeconds = (now - last) / 1000
    if (elapsedSeconds < windowSeconds) {
      throw new CooldownError(Math.ceil(windowSeconds - elapsedSeconds))
    }
  }
  if (stamps.size >= MAX_ENTRIES) stamps.clear()
  for (const key of keys) stamps.set(key, now)
}

/** Throws CooldownError if any key is inside its window; otherwise stamps all. */
export async function reserveCooldown(
  keys: string[],
  windowSeconds: number,
  now = Date.now(),
): Promise<void> {
  const sharedRequired = process.env.FAUCET_RUNTIME === "aws"
  if (sharedRequired && !(windowSeconds > 0 && Number.isFinite(windowSeconds)))
    throw new Error("Positive cooldown window required")
  if (sharedRequired) return reserveViaDynamo(keys, windowSeconds, now)
  if (windowSeconds <= 0) return
  const redis = redisConfig()
  if (redis) return reserveViaRedis(redis, keys, windowSeconds)
  reserveInMemory(keys, windowSeconds, now)
}

export function resetCooldowns(): void {
  stamps.clear()
}
