/** Where the waitlist page sends an email, and what came back. */
export type JoinResult = "joined" | "invalid" | "failed"

const PROD_HOST = /^(www\.)?zk\.money$/

/** The zkmoney-api route that stores the email: prod's from zk.money, staging's from any other host. */
export const joinUrl = (hostname: string) =>
  `https://api.${PROD_HOST.test(hostname) ? "zk.money" : "staging.zk.money"}/v1/waitlist`

/** A light check before the request. The API checks the address again. */
export const looksLikeEmail = (email: string) =>
  email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)

export interface JoinBody {
  email: string
  /** The visit's traffic source, as the site's pings name it. */
  source: string
  /** The hidden field: empty for a person. */
  website: string
}

/**
 * Posts the email. A 2xx is joined, a 400 is an address the API refused, and anything else, a
 * network error or a request that takes over 10 seconds is failed.
 */
export async function join(
  url: string,
  body: JoinBody,
  fetchImpl: typeof fetch,
): Promise<JoinResult> {
  try {
    // text/plain keeps the request CORS-simple, so it needs no preflight.
    const response = await fetchImpl(url, {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    if (response.ok) return "joined"
    return response.status === 400 ? "invalid" : "failed"
  } catch {
    return "failed"
  }
}
