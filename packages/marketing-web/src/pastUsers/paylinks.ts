import { tierApex } from "../tier"

export const REFRESH_MS = 30_000

export type PaylinkCount =
  | { state: "left"; remaining: number; total: number }
  | { state: "claimed"; total: number }
  | { state: "unavailable" }

const UNAVAILABLE: PaylinkCount = { state: "unavailable" }

export const walletUrl = (hostname: string) => `https://wallet.${tierApex(hostname)}/?welcome-back`

export const countUrl = (hostname: string) =>
  `https://account.${tierApex(hostname)}/domain/eligibility/links`

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0

function countState(body: unknown): PaylinkCount {
  if (typeof body !== "object" || body === null) return UNAVAILABLE
  const { remaining, total } = body as Record<string, unknown>
  if (!isCount(remaining) || !isCount(total) || remaining > total) return UNAVAILABLE
  return remaining === 0 ? { state: "claimed", total } : { state: "left", remaining, total }
}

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
