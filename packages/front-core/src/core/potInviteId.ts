/**
 * The `RequestStorage` row ids a pot or group invitation travels under. Both sides derive them from
 * the same draft id, which is what lets an accept flip the creator's row and a created pot replace
 * the invitee's pending one. A group reuses the invite shape with its own id, so one join path
 * serves both flavors.
 */

const INVITE_ROW_PREFIX = "pot-invite-"
const LINK_ROW_PREFIX = "pot-link-"

/** One member's invitation row — the accept/decline join key. */
export function potInviteRequestId(draftId: string, tag: string): string {
  return `${INVITE_ROW_PREFIX}${draftId}-${tag}`
}

/** The row the created pot's own message lands under, paired with the invite it fulfils. */
export function potLinkRequestId(draftId: string): string {
  return `${LINK_ROW_PREFIX}${draftId}`
}

/** Splits an invite row id back into its parts. A draft id is always `<digits>-<base36>`, so the
 *  rest is the tag, dashes and all. Fail-closed. */
export function parsePotInviteRequestId(id: string): { draftId: string; tag: string } | null {
  if (!id.startsWith(INVITE_ROW_PREFIX)) return null
  const rest = id.slice(INVITE_ROW_PREFIX.length)
  const match = /^([0-9]+-[a-z0-9]+)-(.+)$/.exec(rest)
  return match ? { draftId: match[1]!, tag: match[2]! } : null
}

/** The draft id a created pot's message belongs to, or null when the row is not one. */
export function parsePotLinkRequestId(id: string): string | null {
  return id.startsWith(LINK_ROW_PREFIX) ? id.slice(LINK_ROW_PREFIX.length) || null : null
}
