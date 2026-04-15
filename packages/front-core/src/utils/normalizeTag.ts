/**
 * Normalizes a tag input to bare lowercase form.
 * Strips "@" prefix, ".zk.money" / ".zkmoney" suffix, lowercases, trims.
 * "Mary" -> "mary", "@mary.zk.money" -> "mary", "@mary.zkmoney" -> "mary"
 */
export function normalizeTag(input: string): string {
  let tag = input.trim().toLowerCase()
  if (tag.startsWith("@")) tag = tag.slice(1)
  if (tag.endsWith(".zk.money")) tag = tag.slice(0, -9)
  else if (tag.endsWith(".zkmoney")) tag = tag.slice(0, -8)
  return tag
}

const TAG_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

export function validateTag(tag: string): { valid: boolean; error?: string } {
  const normalized = normalizeTag(tag)
  if (normalized.length < 3) return { valid: false, error: "Tag must be at least 3 characters" }
  if (normalized.length > 32) return { valid: false, error: "Tag must be at most 32 characters" }
  if (!TAG_REGEX.test(normalized))
    return {
      valid: false,
      error: "Tag must be alphanumeric with hyphens, no leading/trailing hyphens",
    }
  return { valid: true }
}
