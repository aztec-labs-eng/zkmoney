import { timingSafeEqual } from "node:crypto"

/** Both checkers use the same normalization as the edge and deployed env parser. */
export function acceptedStamps(current: string, previous?: string): string[] {
  return [...new Set([current, previous].map((value) => value?.trim()).filter(Boolean))] as string[]
}

export function stampMatches(header: string | undefined, secrets: readonly string[]): boolean {
  if (!header) return false
  const supplied = Buffer.from(header)
  let matched = false
  for (const secret of secrets) {
    const expected = Buffer.from(secret)
    // Compare byte lengths, not JS string lengths: malformed Unicode must deny, never throw.
    if (expected.length > 0 && supplied.length === expected.length) {
      matched = timingSafeEqual(supplied, expected) || matched
    }
  }
  return matched
}
