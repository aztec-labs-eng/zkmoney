/**
 * Retry timing for Gmail's quota errors.
 *
 * Google's guidance is exponential backoff starting no sooner than a second. Jitter is not
 * decoration here: every tenant in a cycle hits the same per-project quota, so an unjittered
 * schedule re-synchronises them into the next collision.
 */

export interface BackoffPolicy {
  baseMs: number
  maxMs: number
  maxAttempts: number
  /** Proportional spread, 0 to 1. 0.25 means each delay lands within ±25% of nominal. */
  jitter: number
  /**
   * The longest Retry-After this cycle will sit out. Beyond it the call gives up and the next
   * cycle retries — a scan that sleeps for ten minutes is a stuck tenant that reports as healthy.
   */
  maxRetryAfterMs: number
}

export const DEFAULT_BACKOFF: BackoffPolicy = {
  baseMs: 1_000,
  maxMs: 32_000,
  maxAttempts: 5,
  jitter: 0.25,
  maxRetryAfterMs: 120_000,
}

/**
 * `null` means do not retry: attempts are spent, or the server asked for longer than this cycle
 * will wait.
 */
export function backoffDelayMs(
  policy: BackoffPolicy,
  attempt: number,
  retryAfterSec: number | undefined,
  random: () => number = Math.random,
): number | null {
  if (attempt >= policy.maxAttempts) return null

  if (retryAfterSec !== undefined) {
    const asked = retryAfterSec * 1000
    return asked > policy.maxRetryAfterMs ? null : asked
  }

  const nominal = Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1))
  const spread = nominal * policy.jitter
  return Math.round(nominal - spread + random() * spread * 2)
}
