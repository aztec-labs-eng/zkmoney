import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import { normalizeTag } from "../../utils/normalizeTag"

/** The one rule a typed tag breaks first. */
export type TagRefusal =
  | "empty"
  | "tooLong"
  | "characters"
  | "edgeHyphen"
  | "innerUnderscore"
  | "doubleHyphen"

/**
 * Why a typed tag was refused, for the inline error under the field. One reason, not the rulebook:
 * the input is checked on every keystroke, so a half-typed tag should not recite every rule it has
 * not broken. `normalizeTag` stays the authority on whether a tag is usable at all; this only
 * explains a no it already returned.
 */
export function tagRefusal(typed: string): TagRefusal | undefined {
  if (normalizeTag(typed) !== null) return undefined
  const bare = typed
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/\.zk\.money$/, "")
  if (!bare) return "empty"
  if (bare.length > MAX_TAG_LENGTH) return "tooLong"
  if (!/^[a-z0-9_-]+$/.test(bare)) return "characters"
  if (bare.startsWith("-") || bare.endsWith("-")) return "edgeHyphen"
  if (/[^_]_/.test(bare)) return "innerUnderscore"
  return "doubleHyphen"
}
