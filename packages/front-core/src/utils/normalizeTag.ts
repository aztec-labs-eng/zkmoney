import { normalize } from "viem/ens"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"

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
 * wallet's own generated tags use ("honk-goose"). Hyphens may not lead or trail: a tag is rendered
 * as the `<tag>.zk.money` subdomain label in QR and handshake links.
 *
 * The charset alone does not decide a tag. `isTagShape` does.
 */
export const TAG_REGEX = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

export const TAG_FORMAT_HINT = "Letters, digits and hyphens"

/**
 * Whether a bare tag can be claimed and resolved.
 *
 * A tag is an ENS label: registration hashes `<tag>.<ensDomain>` and `zk.money` is the mainnet
 * domain. Nothing downstream re-checks it, since `composeWireNameHash` hashes raw and the claim
 * server only ever sees the 32-byte node, so this is the one place ENSIP-15 is enforced. It runs
 * the same normalizer every ENS client runs rather than restating its rules, which the charset
 * would otherwise leak: `bob_smith` (underscore past the leading run) and `xn--foo` (`--` in the
 * 3rd and 4th position) are both spellable here and both unresolvable.
 *
 * A tag the normalizer only accepts after rewriting it is a failure, not a fix. Callers that hash
 * or verify need the exact bytes, so folding "Alice" to "alice" here would hide a mismatch.
 */
export function isTagShape(tag: string): boolean {
  if (!TAG_REGEX.test(tag)) return false
  try {
    return normalize(tag) === tag
  } catch {
    return false
  }
}

export function validateTag(tag: string): { valid: boolean; error?: string } {
  const normalized = normalizeTag(tag)
  if (!normalized) return { valid: false, error: "Tag cannot be empty" }
  if (normalized.length > MAX_TAG_LENGTH)
    return { valid: false, error: `Tag must be at most ${MAX_TAG_LENGTH} characters` }
  // Split out of the shape error below because it is the one an X-style handle trips.
  if (/[^_]_/.test(normalized)) return { valid: false, error: "Underscores only at the start" }
  if (!isTagShape(normalized))
    return { valid: false, error: `${TAG_FORMAT_HINT}, with no leading or trailing hyphen` }
  return { valid: true }
}

/** Predicate form of `validateTag`, for input fields that only need the boolean. */
export function isValidTag(tag: string): boolean {
  return validateTag(tag).valid
}
