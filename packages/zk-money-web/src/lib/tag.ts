// Tag normalization + validation, duplicated from
// `packages/front-core/src/utils/normalizeTag.ts`. This SPA is a standalone,
// zero-`@obsidion`-dep package (web-faucet model), so the helper is copied
// rather than imported.
//
// LOCKSTEP: `TAG_REGEX` MUST stay byte-identical to the gateway's
// `packages/backend/ens-gateway/src/validation/shared.ts` — the gateway
// re-validates server-side, so drift only costs a wasted 404/400 (not a wrong
// address), but keep them in sync anyway. `tag.test.ts` pins the exact source.

export const TAG_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

/** Strip a leading `@` and a trailing `.zk.money`, trim, lowercase. */
export function normalizeTag(input: string): string {
  let tag = input.trim().toLowerCase()
  if (tag.startsWith("@")) tag = tag.slice(1)
  if (tag.endsWith(".zk.money")) tag = tag.slice(0, -9)
  return tag
}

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
