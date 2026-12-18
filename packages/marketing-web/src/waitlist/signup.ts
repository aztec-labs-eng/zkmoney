import { cardPromo } from "../cardPromo"
import { ping, trafficSource } from "../metrics"

/** The general list, plus the three campaign lists. */
export type List = "general" | "app" | "card" | "beta"

/** One sign-up, as the page sends it. The Card list asks for the region its invites open by. */
export type Signup =
  | {
      list: "general"
      email: string
      interests: string[]
      /** Optional follow-up answers, keyed by interest. New features holds free text. */
      answers?: { app?: string; card?: string; beta?: string }
    }
  | { list: "app" | "beta"; email: string }
  | { list: "card"; email: string; region: string }

/** The pages' closed campaign names and the analytics buckets they map to. */
export const CAMPAIGNS = ["waitlist", "mobile-app", "card", "beta", "investments"] as const
type Campaign = (typeof CAMPAIGNS)[number]

const PROD_HOST = /^(www\.)?zk\.money$/
const REGIONS: Record<string, string> = { "latin-america": "latin-america-caribbean" }
const LIST_PAGE: Record<List, string> = {
  general: "waitlist",
  app: "mobile_app",
  card: "card",
  beta: "beta",
}

/** The zkmoney-api endpoint: production from zk.money, staging from every other host. */
export function waitlistUrl(hostname: string): string {
  return `https://api.${PROD_HOST.test(hostname) ? "zk.money" : "staging.zk.money"}/v1/waitlist`
}

/**
 * A visit's campaign, cut to the API's closed set. Unknown tags become `other`; no raw tag leaves
 * the page in a ping.
 */
export function campaignOf(href: string): Campaign | "other" | undefined {
  const value = new URL(href).searchParams.get("utm_campaign")?.trim().toLowerCase()
  if (!value) return undefined
  return (CAMPAIGNS as readonly string[]).includes(value) ? (value as Campaign) : "other"
}

interface RequestBody {
  email: string
  list: List
  interests?: string[]
  phone?: string
  region?: string
  suggestion?: string
  source: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  website: string
}

/** The answers a page sends to the API. `website` is empty for a person and holds a bot's value. */
export function signupRequest(
  signup: Signup,
  href: string,
  referrer: string,
  website = "",
): RequestBody {
  const params = new URL(href).searchParams
  const utm = (key: string) => params.get(key)?.trim().slice(0, 100) || undefined
  const body: RequestBody = {
    email: signup.email,
    list: signup.list,
    source: trafficSource(href, referrer),
    ...(utm("utm_source") && { utm_source: utm("utm_source") }),
    ...(utm("utm_medium") && { utm_medium: utm("utm_medium") }),
    ...(utm("utm_campaign") && { utm_campaign: utm("utm_campaign") }),
    website,
  }
  if (signup.list === "general") {
    body.interests = cardPromo ? signup.interests : signup.interests.filter((i) => i !== "card")
    if (signup.answers?.app) body.phone = signup.answers.app
    if (cardPromo && signup.answers?.card) {
      const region = signup.answers.card
      body.region = REGIONS[region] ?? region
    }
    if (signup.answers?.beta) body.suggestion = signup.answers.beta.trim().slice(0, 280)
  }
  if (signup.list === "card") body.region = signup.region
  return body
}

/**
 * Sends the sign-up to zkmoney-api. A 204 is joined, a 400 means the API refused the email, and
 * every other status, a network error or a timeout throws so the form never shows false success.
 */
export class InvalidEmailError extends Error {
  constructor() {
    super("Invalid email")
    this.name = "InvalidEmailError"
  }
}

export async function submitSignup(
  signup: Signup,
  fetchImpl: typeof fetch = fetch,
  href = location.href,
  referrer = document.referrer,
  website = "",
): Promise<void> {
  let response: Response
  try {
    // text/plain keeps the request CORS-simple, so it needs no preflight.
    response = await fetchImpl(waitlistUrl(new URL(href).hostname), {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(signupRequest(signup, href, referrer, website)),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new Error("Waitlist request failed")
  }
  if (response.status === 204) {
    const campaign = campaignOf(href)
    ping("marketing_waitlist_joined", {
      list: signup.list,
      page: LIST_PAGE[signup.list],
      source: trafficSource(href, referrer),
      ...(campaign && { campaign }),
      interest_app:
        signup.list === "app" || (signup.list === "general" && signup.interests.includes("app")),
      interest_card:
        cardPromo &&
        (signup.list === "card" ||
          (signup.list === "general" && signup.interests.includes("card"))),
      interest_beta:
        signup.list === "beta" || (signup.list === "general" && signup.interests.includes("beta")),
    })
    return
  }
  if (response.status === 400) throw new InvalidEmailError()
  throw new Error("Waitlist request failed")
}
