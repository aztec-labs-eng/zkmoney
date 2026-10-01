// Shared invite-link + OG-card constants. Imported by the server, the Vite client, and the edge
// middleware, so keep this file dependency-free.

/**
 * 27 symbols: lowercase consonants (no l) + digits 2-9. No vowels, so codes cannot spell words;
 * no 0/1/l, so they are visually unambiguous and safe to read aloud. 27^7 of the 7-char codes
 * below is ~10.5 billion possibilities.
 */
export const INVITE_CODE_ALPHABET = "bcdfghjkmnpqrstvwxz23456789"

export const INVITE_CODE_LENGTH = 7

export const INVITE_CODE_RE = new RegExp(`^[${INVITE_CODE_ALPHABET}]{${INVITE_CODE_LENGTH}}$`)

/** Bare tag shape: lowercase letters, digits, internal hyphens, 3-30 chars (ENSIP-15 bounds the
 * rest; src/tagShape.ts runs the normalizer). A 7-char tag with no vowels is also a valid code, so
 * the two namespaces overlap and a bare path cannot tell them apart. */
export const INVITE_TAG_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/i

/** The public tag form of an invite link is `<invite host>/@<tag>`: the prefix keeps it apart from
 * a bare `<invite host>/<code>`, so a tag that spells a code never resolves as one. */
export const INVITE_TAG_PATH_PREFIX = "@"

/** The tag behind an invite path segment (`@alice`, or the same with the prefix percent-encoded),
 * or null when the segment is not the tag form. */
export function inviteTagFromPath(segment: string): string | null {
  const tag = segment.startsWith(INVITE_TAG_PATH_PREFIX)
    ? segment.slice(INVITE_TAG_PATH_PREFIX.length)
    : segment.startsWith("%40")
    ? segment.slice(3)
    : null
  return tag !== null && INVITE_TAG_RE.test(tag) ? tag : null
}

/** Where a sign-up came from: the link pre-filled into the share-on-X compose, or the
 * general-purpose link the user copies and shares anywhere. */
export const INVITE_LINK_SOURCE_TYPE = {
  SHARE_TAG_ON_X: "share-tag-on-x",
  GENERAL_INVITE: "general-invite",
} as const

export type InviteLinkSourceType =
  (typeof INVITE_LINK_SOURCE_TYPE)[keyof typeof INVITE_LINK_SOURCE_TYPE]

export const INVITE_LINK_SOURCE_TYPES: InviteLinkSourceType[] =
  Object.values(INVITE_LINK_SOURCE_TYPE)

/** Cookie carrying the last visited invite code so the sign-up hook can attribute it
 * server-side. */
export const INVITE_COOKIE_NAME = "lcw_invite"

export const INVITE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30

/** The invite code in a cookie string (a `Cookie` header or `document.cookie`), not yet checked. */
export function inviteCodeFromCookies(cookies: string | null): string | null {
  return cookies?.match(new RegExp(`(?:^|;\\s*)${INVITE_COOKIE_NAME}=([^;]+)`))?.[1] ?? null
}

/** Request header carrying the invite code the page arrived with; sign-up prefers it over the
 * cookie, which may be an older, `HttpOnly` one this browser's script cannot replace. */
export const INVITE_CODE_HEADER = "x-lcw-invite"

// ---------------------------------------------------------------------------
// OpenGraph card image (one per user, shared by both of their invite links).
// ---------------------------------------------------------------------------

export const OG_IMAGE_WIDTH = 1200
export const OG_IMAGE_HEIGHT = 630

/** The static site card, public/og.png, which index.html also describes. */
export const SITE_CARD = { width: 1200, height: 600, alt: "zk.money, your money is your business" }

/** Bumped when the card design changes; a link whose stored key is not current gets a new card. */
export const OG_IMAGE_VERSION = 2

/** S3 key for a handle's card at the current design version. */
export function ogImageKey(handle: string): string {
  return `og/v${OG_IMAGE_VERSION}/${handle.toLowerCase()}.png`
}
