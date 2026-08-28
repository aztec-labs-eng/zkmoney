/**
 * Normalizes a tag input to bare lowercase form.
 * Strips "@" prefix, ".zk.money" suffix, lowercases, trims.
 * "Mary" -> "mary", "@mary.zk.money" -> "mary"
 */
export function normalizeTag(input: string): string {
  let tag = input.trim().toLowerCase()
  if (tag.startsWith("@")) tag = tag.slice(1)
  if (tag.endsWith(".zk.money")) tag = tag.slice(0, -9)
  return tag
}

/**
 * The X handle alphabet (`A-Za-z0-9_`, already lowercased by `normalizeTag`) plus `-`, which the
 * wallet's own generated tags use ("honk-goose"). Every X handle has to be claimable and
 * resolvable, so this charset can only ever be a superset of theirs. Hyphens may not lead or
 * trail, matching the ENS label a tag registers as.
 *
 * Exported because this pair is also the handshake packet's tag validator (`handshakeInlineCodec`)
 * — the wire and the registry must agree on what a tag is.
 */
export const TAG_REGEX = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

/** X caps handles at 15 chars; the headroom is for tags claimed off the X rail. */
export const MAX_TAG_LENGTH = 32

export const TAG_FORMAT_HINT = "Letters, digits, underscores or hyphens"

export function validateTag(tag: string): { valid: boolean; error?: string } {
  const normalized = normalizeTag(tag)
  if (!normalized) return { valid: false, error: "Tag cannot be empty" }
  if (normalized.length > MAX_TAG_LENGTH)
    return { valid: false, error: `Tag must be at most ${MAX_TAG_LENGTH} characters` }
  if (!TAG_REGEX.test(normalized))
    return { valid: false, error: `${TAG_FORMAT_HINT}, with no leading or trailing hyphen` }
  return { valid: true }
}

/** Predicate form of `validateTag`, for input fields that only need the boolean. */
export function isValidTag(tag: string): boolean {
  return validateTag(tag).valid
}
