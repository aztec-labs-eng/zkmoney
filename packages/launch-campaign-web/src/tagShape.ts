import { normalize } from "viem/ens"
import { INVITE_TAG_RE } from "../lib/invite/constants"

/**
 * Bare tag rules, shared by the picker (Register.tsx) and the reserve proxy (api/registration.ts)
 * so the server refuses exactly what the UI does. Case-sensitive, unlike the invite lookup: an
 * uppercase tag is refused, not folded.
 */
const BARE_TAG = new RegExp(INVITE_TAG_RE.source)

/**
 * Whether a tag can be reserved.
 *
 * The tag is the label of the `<tag>.<ensDomain>` name the wire nameHash commits to
 * (registration-fee.md), so ENSIP-15 bounds it, and nothing downstream re-checks: the nameHash is
 * hashed raw and the claim server only ever sees the 32-byte node. Running the normalizer rather
 * than restating its rules catches what the charset leaks, which here is `--` in the 3rd and 4th
 * position ("xn--foo").
 *
 * Stricter than the wallet's own gate (front-core `normalizeTag.ts`) on length and underscores.
 * Both are subsets of ENSIP-15, which is what has to hold.
 */
export function isBareTag(value: string): boolean {
  if (!BARE_TAG.test(value)) return false
  try {
    return normalize(value) === value
  } catch {
    return false
  }
}

/**
 * Why a tag was refused, for the picker's inline error. One reason, not the rulebook: the field
 * is checked on every keystroke, so a half-typed name should say it is short rather than recite
 * every rule it has not broken yet.
 */
export function bareTagError(value: string): string | undefined {
  if (isBareTag(value)) return undefined
  if (value.length < 3) return "At least 3 characters"
  if (value.length > 30) return "At most 30 characters"
  if (!/^[a-z0-9-]+$/.test(value)) return "Letters, numbers and hyphens only"
  if (value.startsWith("-") || value.endsWith("-")) return "No leading or trailing hyphen"
  return "No double hyphen in the 3rd and 4th place"
}
