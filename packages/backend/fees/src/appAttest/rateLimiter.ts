const MAX_DAILY_TX = 20
const RATE_LIMIT_WINDOW = 24 * 60 * 60 * 1000 // 24 hours in ms

export const userRateLimitStore = new Map<string, { count: number; resetTime: number }>()

/**
 * Check if a user is within their daily rate limit.
 * Returns the current tx_index (0-based) if allowed, or null if over the limit.
 */
export function checkUserRateLimit(userIdHashHex: string): number | null {
  const now = Date.now()
  const userData = userRateLimitStore.get(userIdHashHex)

  if (!userData || now > userData.resetTime) {
    // Reset or initialize
    userRateLimitStore.set(userIdHashHex, {
      count: 1,
      resetTime: now + RATE_LIMIT_WINDOW,
    })
    return 0 // first tx, index 0
  }

  if (userData.count >= MAX_DAILY_TX) {
    return null // over limit
  }

  const txIndex = userData.count
  userData.count++
  return txIndex
}

/**
 * Clear the rate limit store (for testing).
 */
export function clearUserRateLimitStore(): void {
  userRateLimitStore.clear()
}

// Periodic cleanup of expired entries
setInterval(() => {
  const now = Date.now()
  for (const [id, data] of userRateLimitStore.entries()) {
    if (now > data.resetTime) {
      userRateLimitStore.delete(id)
    }
  }
}, RATE_LIMIT_WINDOW)
