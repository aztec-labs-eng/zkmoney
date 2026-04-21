export function getUtcDateInt(): number {
  const now = new Date()
  return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()
}
