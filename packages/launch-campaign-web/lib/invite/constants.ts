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

/** The path tag form, `<invite host>/@<tag>`: the prefix keeps it apart from a bare
 * `<invite host>/<code>`, so a tag that spells a code never resolves as one. */
export const INVITE_TAG_PATH_PREFIX = "@"

/** The public tag link: `<invite host>/?<tag>` on a bare invite domain, `<base>/@<tag>` under a
 * path base (the local /invite flavor), whose root is not the invite route. */
export function inviteTagUrl(base: string, tag: string): string {
  return /^https?:\/\/[^/]+$/.test(base)
    ? `${base}/?${tag}`
    : `${base}/${INVITE_TAG_PATH_PREFIX}${tag}`
}

/** The tag behind a bare invite-host query (`?alice`): the one valueless key shaped like a tag, so
 * appended tracking parameters keep it. Null when there is none. */
export function inviteTagFromQuery(search: string): string | null {
  const tags = [...new URLSearchParams(search)].filter(
    ([key, value]) => value === "" && INVITE_TAG_RE.test(key),
  )
  return tags.length === 1 ? tags[0][0] : null
}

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

// ---------------------------------------------------------------------------
// OpenGraph card image (one per user, shared by both of their invite links).
// ---------------------------------------------------------------------------

export const OG_IMAGE_WIDTH = 1200
export const OG_IMAGE_HEIGHT = 630

/** The static site card, public/og.png, which index.html also describes. */
export const SITE_CARD = { width: 1200, height: 600, alt: "zk.money, your money is your business" }

/** S3 key for a handle's card; one image per handle, generated once. */
export function ogImageKey(handle: string): string {
  return `og/${handle.toLowerCase()}.png`
}

/** Base template the xAI edit starts from, relative to the package root. */
export const OG_TEMPLATE_PATH = "lib/invite/og-template.png"

/** Prompt sent to the xAI image edit API; "{handle}" is replaced with the user's bare X handle
 * (the leading @ is part of the prompt text). */
export const OG_IMAGE_PROMPT =
  "Edit the attached zk.money invitation card template. Keep the layout, background, colors and " +
  "branding exactly as they are. Render the payment tag \"@{handle}\" prominently in bold in the " +
  "card's central tag area, in the same clean sans-serif style as the template. Reproduce " +
  "\"@{handle}\" verbatim, character for character: it must begin with a single \"@\" followed by " +
  "the handle's exact spelling and casing, with nothing dropped, added or restyled. Do not add " +
  "any other text, logos or decorations. The result must be a crisp 1200x630 social share card."

export const XAI_IMAGE_EDIT_URL = "https://api.x.ai/v1/images/edits"

/** Imagine Image 2.0 (the August 2026 release); override per environment with XAI_IMAGE_MODEL
 * (grok-imagine-image-quality is the fallback if 2.0 rejects an edits call). */
export const XAI_IMAGE_MODEL_DEFAULT = "grok-imagine-image-2.0"
