/**
 * Acquisition-channel taxonomy (ULT-775, the ULT-438 vocabulary re-targeted at the shipped app).
 * Campaign links MUST be minted with `?utm_source=<one of these>`; any other value counts as
 * "direct" — the vocabulary is closed so raw referrers and query strings never propagate.
 *
 *   email   Aztec Foundation email campaign
 *   x-post  organic X posts (all variants; also the referrer fallback for x.com arrivals)
 *   x-ads   paid X ads
 *   invite  invite-share landings (also inferred from the ?invite= arrival)
 *   direct  everything else, including unknown utm_source values
 */
export const TRAFFIC_SOURCES = ["email", "x-post", "x-ads", "invite", "direct"] as const

export type TrafficSource = (typeof TRAFFIC_SOURCES)[number]

export function isTrafficSource(value: unknown): value is TrafficSource {
  return typeof value === "string" && (TRAFFIC_SOURCES as readonly string[]).includes(value)
}

/** The `utm_medium` of the reminder emails' claim link (ULT-1048), beside `utm_source=email`. */
export const REMINDER_UTM_MEDIUM = "reminder"

/** First-party attribution cookie, the lcw_invite pattern: set on a tagged landing, read once by
 * the sign-up hook onto the user row. Holds only a taxonomy value, never a raw referrer. */
export const SOURCE_COOKIE_NAME = "lcw_src"
export const SOURCE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30
