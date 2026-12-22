export interface RetryOptions {
  maxAttempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
  onRetry?: (err: unknown, attempt: number, nextDelayMs: number) => void
  description?: string
}

const DEFAULT_MAX_ATTEMPTS = 10
const DEFAULT_BASE_DELAY_MS = 2_000
const DEFAULT_MAX_DELAY_MS = 60_000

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
