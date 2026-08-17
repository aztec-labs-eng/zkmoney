import { createHash } from "crypto"

/**
 * Fingerprint of one oxide manifest entry, for `oxide.expectedEntryHash` — the identity a git sha
 * cannot provide, since oxide both redeploys a commit with new addresses and republishes one
 * unchanged.
 *
 * Canonical form: the entry's key/value pairs, keys sorted, `timestamp` excluded — a republish
 * differs only there and is not a change anyone reads, so hashing it would turn every no-op
 * republish into reported drift. Sorting removes the serializer's key order from the identity.
 * Nested values are refused: entries are flat today, and a nested one would smuggle order
 * dependence back in, so the canonical form is extended deliberately or not at all.
 */
export const ENTRY_HASH_SENTINEL = "0x" + "0".repeat(64)

export class OxideEntryShapeError extends Error {}

export function canonicalizeOxideEntry(entry: Record<string, unknown>): string {
  const keys = Object.keys(entry)
    .filter((k) => k !== "timestamp")
    .sort()
  for (const k of keys) {
    const v = entry[k]
    if (v !== null && typeof v === "object") {
      throw new OxideEntryShapeError(
        `oxide manifest entry field "${k}" is not a primitive — extend the canonical form ` +
          "deliberately before hashing nested entries",
      )
    }
  }
  return JSON.stringify(keys.map((k) => [k, entry[k]]))
}

export function oxideEntryHash(entry: Record<string, unknown>): string {
  return "0x" + createHash("sha256").update(canonicalizeOxideEntry(entry)).digest("hex")
}
