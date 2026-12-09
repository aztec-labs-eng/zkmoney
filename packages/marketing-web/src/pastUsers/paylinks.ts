/** How many $10 paylinks are left for past users, and where the page reads it and sends people. */
import { tierApex } from "../tier"

/** The account service lets a browser cache the count for 30 seconds. */
export const REFRESH_MS = 30_000

export type PaylinkCount =
  | { state: "left"; remaining: number; total: number }
  | { state: "claimed"; total: number }
  | { state: "unavailable" }

const UNAVAILABLE: PaylinkCount = { state: "unavailable" }

/** The tier's wallet, which opens its past-user check whether the visitor is signed in or not. */
export const walletUrl = (hostname: string) => `https://wallet.${tierApex(hostname)}/?welcome-back`

/** The tier's account service route that counts the paylinks. */
export const countUrl = (hostname: string) =>
  `https://account.${tierApex(hostname)}/domain/eligibility/links`

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0

/**
 * A `{ remaining, total }` body as the page's state. An empty supply has none left. Any other body
 * is unavailable.
 */
function countState(body: unknown): PaylinkCount {
  if (typeof body !== "object" || body === null) return UNAVAILABLE
  const { remaining, total } = body as Record<string, unknown>
  if (!isCount(remaining) || !isCount(total) || remaining > total) return UNAVAILABLE
  return remaining === 0 ? { state: "claimed", total } : { state: "left", remaining, total }
}

/**
 * Reads the count. A network error, a status other than 200, a malformed body or a read that
 * takes over 10 seconds is unavailable.
 */
export async function readCount(url: string, fetchImpl: typeof fetch): Promise<PaylinkCount> {
  try {
    const response = await fetchImpl(url, {
      credentials: "omit",
      signal: AbortSignal.timeout(10_000),
    })
    return response.status === 200 ? countState(await response.json()) : UNAVAILABLE
  } catch {
    return UNAVAILABLE
  }
}
