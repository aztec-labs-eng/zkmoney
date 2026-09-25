/**
 * Client-side traffic-source capture (ULT-775). Resolves the landing's acquisition channel from
 * the closed taxonomy, remembers it for the visit (the `source` prop on campaign_landing_view)
 * and, when tagged, in the first-party lcw_src cookie the sign-up hook persists onto the user
 * row — beside referred_by_invite_code, the pattern this sits next to.
 */
import {
  REMINDER_UTM_MEDIUM,
  SOURCE_COOKIE_MAX_AGE_SECONDS,
  SOURCE_COOKIE_NAME,
  isTrafficSource,
  type TrafficSource,
} from "../../lib/traffic-source/constants"
import { pingOncePerVisit } from "./metrics"

/** X hosts whose referrals count as x-post when the link carried no utm_source. */
const X_REFERRER_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "t.co"])

function cookieSource(cookies: string): TrafficSource | null {
  const match = cookies.match(new RegExp(`(?:^|;\\s*)${SOURCE_COOKIE_NAME}=([^;]+)`))
  return match && isTrafficSource(match[1]) ? match[1] : null
}

/** Pure resolution, exported for tests. A fresh signal (utm_source, invite arrival, X referrer)
 * re-attributes; otherwise the stored cookie stands; otherwise direct. */
export function resolveTrafficSource(input: {
  url: string
  referrer: string
  cookies: string
}): TrafficSource {
  let params: URLSearchParams
  try {
    params = new URL(input.url).searchParams
  } catch {
    params = new URLSearchParams()
  }
  const utm = params.get("utm_source")
  if (isTrafficSource(utm) && utm !== "direct") return utm
  if (params.has("invite")) return "invite"
  try {
    if (input.referrer && X_REFERRER_HOSTS.has(new URL(input.referrer).hostname)) return "x-post"
  } catch {
    // An unparseable referrer is no referrer.
  }
  return cookieSource(input.cookies) ?? "direct"
}

let visitSource: TrafficSource = "direct"

/**
 * Runs once pre-render (main.tsx), before captureInviteParam strips ?invite. Only the taxonomy
 * value survives: utm_source is removed from the URL, and neither the referrer nor any query
 * string is stored or sent anywhere.
 */
export function captureTrafficSource(): void {
  visitSource = resolveTrafficSource({
    url: window.location.href,
    referrer: document.referrer,
    cookies: document.cookie,
  })
  if (visitSource !== "direct") {
    document.cookie = `${SOURCE_COOKIE_NAME}=${visitSource}; path=/; max-age=${SOURCE_COOKIE_MAX_AGE_SECONDS}; samesite=lax`
  }
  const url = new URL(window.location.href)
  // A reminder email's claim link is counted here, whichever screen the session leads to. The
  // utm_source it keys on is stripped below, so a reload is not another click.
  const params = url.searchParams
  if (params.get("utm_source") === "email" && params.get("utm_medium") === REMINDER_UTM_MEDIUM) {
    pingOncePerVisit("campaign_reminder_clicked", { source: "email" })
  }
  if (url.searchParams.has("utm_source")) {
    url.searchParams.delete("utm_source")
    window.history.replaceState(null, "", url)
  }
}

/** The visit's channel, for the landing and sign-in view pings. */
export function trafficSource(): TrafficSource {
  return visitSource
}
