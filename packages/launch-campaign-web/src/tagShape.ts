import { normalize } from "viem/ens"

/**
 * Bare tag rules: lowercase letters, digits, internal hyphens, 3-30 chars. Shared by the picker
 * (Register.tsx) and the reserve proxy (api/registration.ts) so the server refuses exactly what
 * the UI does.
 */
const BARE_TAG = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/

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
