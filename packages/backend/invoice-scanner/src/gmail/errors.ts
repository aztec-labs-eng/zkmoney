/**
 * Gmail failure classification.
 *
 * Three questions decide what the caller does, and only these three: retry after a wait, give up
 * on this tenant now, or drop the history cursor and re-scan. Everything else is detail for the
 * log.
 */

/** Google's error envelope, as returned by every Gmail endpoint. */
interface GoogleErrorBody {
  error?: {
    code?: number
    message?: string
    status?: string
    errors?: Array<{ domain?: string; reason?: string; message?: string }>
  }
}

/** 403 reasons that mean "too fast", as opposed to "not allowed". */
const QUOTA_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "dailyLimitExceeded",
  "quotaExceeded",
])

const RETRYABLE_STATUSES = new Set([500, 502, 503, 504])

export class GmailApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail: { reason?: string; retryAfterSec?: number; method?: string } = {},
  ) {
    super(message)
    this.name = "GmailApiError"
  }

  /**
   * A 403 is two different failures wearing one status: a quota reason means back off, anything
   * else means this tenant's grant does not cover the call and waiting will never fix it.
   */
  get rateLimited(): boolean {
    if (this.status === 429) return true
    return this.status === 403 && QUOTA_REASONS.has(this.detail.reason ?? "")
  }

  get retryable(): boolean {
    return this.rateLimited || RETRYABLE_STATUSES.has(this.status)
  }

  /** Nothing later in the cycle can succeed either: stop the tenant rather than burn its quota. */
  get fatalForTenant(): boolean {
    return this.status === 401 || (this.status === 403 && !this.rateLimited)
  }
}

/**
 * `history.list` answered 404: the stored cursor is older than Gmail's retention. Records are kept
 * "typically at least a week", sometimes hours, so this is expected operation and not a fault. The
 * only recovery is a full scan.
 */
export class HistoryExpiredError extends Error {
  constructor(readonly startHistoryId: string) {
    super(`gmail history ${startHistoryId} has expired`)
    this.name = "HistoryExpiredError"
  }
}

function parseErrorBody(text: string): { reason?: string; message?: string } {
  try {
    const body = JSON.parse(text) as GoogleErrorBody
    return { reason: body.error?.errors?.[0]?.reason, message: body.error?.message }
  } catch {
    return {}
  }
}

/**
 * Delta-seconds or an HTTP-date. Gmail rarely sends Retry-After, but when it does it is the only
 * number in the exchange that reflects the real budget, so it outranks our own backoff.
 */
export function retryAfterSeconds(header: string | null, now: number): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  const at = Date.parse(trimmed)
  if (Number.isNaN(at)) return undefined
  return Math.max(0, Math.ceil((at - now) / 1000))
}

export function gmailErrorFrom(
  status: number,
  bodyText: string,
  headers: Headers,
  method: string,
  now: number,
): GmailApiError {
  const { reason, message } = parseErrorBody(bodyText)
  return new GmailApiError(
    status,
    `${method} failed: ${status} ${message ?? bodyText.slice(0, 200)}`,
    {
      reason,
      retryAfterSec: retryAfterSeconds(headers.get("retry-after"), now),
      method,
    },
  )
}
