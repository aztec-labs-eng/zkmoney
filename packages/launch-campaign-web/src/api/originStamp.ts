import { timingSafeEqual } from "node:crypto"

// The prod-backed preview hosts: the campaign preview rides under /launch on its wallet preview.
const PREVIEW_LABEL = /^wallet-pr-\d+$/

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

/** A preview credential must never collapse into the canonical credential set. */
export function stampsOverlap(left: readonly string[], right: readonly string[]): boolean {
  const values = new Set(left)
  return right.some((value) => values.has(value))
}

/** True when the edge says the request arrived on a prod-backed campaign preview host. */
export function isPreviewHost(host: string | undefined, suffix: string | undefined): boolean {
  const zone = suffix?.trim().toLowerCase()
  const name = host?.trim().toLowerCase()
  if (!zone || !name || !name.endsWith(`.${zone}`)) return false
  return PREVIEW_LABEL.test(name.slice(0, -(zone.length + 1)))
}

/** Canonical stamps work on every edge; the distinct preview stamp is bound to preview hosts. */
export function originStampMatches(
  header: string | undefined,
  forwardedHost: string | undefined,
  canonical: readonly string[],
  preview: readonly string[],
  previewHostSuffix: string | undefined,
): boolean {
  if (stampMatches(header, canonical)) return true
  return stampMatches(header, preview) && isPreviewHost(forwardedHost, previewHostSuffix)
}
