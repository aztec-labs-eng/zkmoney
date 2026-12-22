import { MAX_TAG_LENGTH } from "@obsidion/core/constants"

export function tagError(typed: string, normalized: string | null): string | undefined {
  if (normalized !== null) return undefined
  const bare = typed
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/\.zk\.money$/, "")
  if (!bare) return "Enter a tag"
  if (bare.length > MAX_TAG_LENGTH) return `At most ${MAX_TAG_LENGTH} characters`
  if (!/^[a-z0-9_-]+$/.test(bare)) return "Letters, numbers and hyphens only"
  if (bare.startsWith("-") || bare.endsWith("-")) return "No leading or trailing hyphen"
  if (/[^_]_/.test(bare)) return "Underscores only at the start"
  return "No double hyphen in the 3rd and 4th place"
}
