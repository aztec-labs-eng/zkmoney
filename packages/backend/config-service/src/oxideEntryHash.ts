import { createHash } from "crypto"

/**
 * Fingerprint of one oxide manifest entry, for `oxide.expectedEntryHash` — the identity a git sha
 * cannot provide, since oxide both redeploys a commit with new addresses and republishes one
 * unchanged.
 *
 * Canonical form: the entry's key/value pairs, keys sorted, `timestamp` excluded — a republish
 * differs only there and is not a change anyone reads, so hashing it would turn every no-op
 * republish into reported drift. Sorting removes the serializer's key order from the identity.
 *
 * Values are limited to strings, booleans, and null — the types JSON.stringify maps one-to-one.
 * Everything else is refused rather than hashed: an object would smuggle order dependence back in,
 * and a number would let distinct entries collide (9007199254740993 rounds to ...992, 1e400
 * serializes as null, -0 as 0), which for a drift fingerprint means missed drift. Oxide's entries
 * are all-string today, so a refused value is a manifest shape change to canonicalize
 * deliberately, not silently.
 */
export const ENTRY_HASH_SENTINEL = "0x" + "0".repeat(64)

export class OxideEntryShapeError extends Error {}

export function canonicalizeOxideEntry(entry: Record<string, unknown>): string {
  const keys = Object.keys(entry)
    .filter((k) => k !== "timestamp")
    .sort()
  for (const k of keys) {
    const v = entry[k]
    if (v !== null && typeof v !== "string" && typeof v !== "boolean") {
      throw new OxideEntryShapeError(
        `oxide manifest entry field "${k}" is not a string, boolean, or null — extend the ` +
          "canonical form deliberately before hashing it",
      )
    }
  }
  return JSON.stringify(keys.map((k) => [k, entry[k]]))
}

export function oxideEntryHash(entry: Record<string, unknown>): string {
  return "0x" + createHash("sha256").update(canonicalizeOxideEntry(entry)).digest("hex")
}
