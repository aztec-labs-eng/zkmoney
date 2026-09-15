// Retry an async operation with exponential backoff. Designed for the
// boot path of backend services that depend on an Aztec node + L1 RPC —
// both of which can be transiently down at task-startup time without
// being broken. Without retries, the task crashes and ECS restarts in a
// tight loop until the dependency returns; with retries, brief outages
// are absorbed.
//
// Caller controls how patient the retry is via maxAttempts + baseDelayMs.
// Defaults are chosen so the total wait is ~5 min before giving up,
// matching ECS's default healthCheck startPeriod (60-180s usually) plus
// some headroom.

export interface RetryOptions {
  // How many times to attempt the operation. First attempt counts as #1.
  // After maxAttempts failures the error from the last attempt is rethrown.
  maxAttempts?: number
  // Initial delay before the second attempt. Doubles per attempt.
  baseDelayMs?: number
  // Hard cap on per-attempt delay (the doubling stops capping there).
  maxDelayMs?: number
  // Called before each retry with the error + attempt count. Default is
  // a console.warn — wire in a logger for richer formatting.
  onRetry?: (err: unknown, attempt: number, nextDelayMs: number) => void
  // Free-text used in the default onRetry logger output to help operators
  // identify which call is being retried (e.g., "getL1Addresses").
  description?: string
}

// Shared with backoffTotalMs, so a derived budget cannot drift from the schedule actually walked.
const DEFAULT_MAX_ATTEMPTS = 10
const DEFAULT_BASE_DELAY_MS = 2_000
const DEFAULT_MAX_DELAY_MS = 60_000

/**
 * Total delay retryWithBackoff sleeps across a full run — one delay between each consecutive pair
 * of attempts. Callers derive time budgets from this (settleRetry's safety bound; jwk-cron's
 * stated operational window rides the no-options total).
 */
export function backoffTotalMs(
  options: Pick<RetryOptions, "maxAttempts" | "baseDelayMs" | "maxDelayMs"> = {},
): number {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
  let total = 0
  for (let attempt = 1; attempt < maxAttempts; attempt++) {
    total += Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1))
  }
  return total
}

export async function retryWithBackoff<T>(
  op: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
  const description = options.description ?? "operation"

  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await op()
    } catch (err) {
      lastErr = err
      if (attempt === maxAttempts) break
      const delay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1))
      if (options.onRetry) {
        options.onRetry(err, attempt, delay)
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        console.warn(
          `[retry] ${description} attempt ${attempt}/${maxAttempts} failed: ${msg} — retrying in ${delay}ms`,
        )
      }
      await new Promise((r) => setTimeout(r, delay))
    }
  }
  throw lastErr
}
