const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * Whole days remaining until `target`, rounded up so a partial day still reads as
 * a full one. Returns 0 once the target has passed.
 */
export function daysUntil(target: Date, now: Date = new Date()): number {
  const remaining = target.getTime() - now.getTime()
  if (!Number.isFinite(remaining) || remaining <= 0) return 0
  return Math.ceil(remaining / MS_PER_DAY)
}
