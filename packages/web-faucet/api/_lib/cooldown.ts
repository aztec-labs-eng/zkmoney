// Best-effort in-memory cooldown. State lives per serverless instance, so this
// throttles the common warm-instance case but is not a hard global rate limit;
// the real gates are the domain whitelist (mainnet) and fixed per-drip amounts.

const stamps = new Map<string, number>()
const MAX_ENTRIES = 10_000

export class CooldownError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super(`Please wait ${retryAfterSeconds}s before requesting again`)
  }
}

export function checkCooldown(keys: string[], windowSeconds: number, now = Date.now()): void {
  if (windowSeconds <= 0) return
  for (const key of keys) {
    const last = stamps.get(key)
    if (last === undefined) continue
    const elapsedSeconds = (now - last) / 1000
    if (elapsedSeconds < windowSeconds) {
      throw new CooldownError(Math.ceil(windowSeconds - elapsedSeconds))
    }
  }
}

export function stampCooldown(keys: string[], now = Date.now()): void {
  if (stamps.size >= MAX_ENTRIES) stamps.clear()
  for (const key of keys) stamps.set(key, now)
}

export function resetCooldowns(): void {
  stamps.clear()
}
