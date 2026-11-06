/** The Christmas season, 1 December to 6 January in local time. */
export function isChristmasSeason(now: number): boolean {
  const date = new Date(now)
  return date.getMonth() === 11 || (date.getMonth() === 0 && date.getDate() <= 6)
}
