// API Gateway HTTP API REQUEST authorizer (payload 2.0, simple responses). This bundle must not
// import API bootstrap, DB, or proof verification. Never log the event or secret document.
// Two stamps: CAMPAIGN_ORIGIN_SECRET (any host) and CAMPAIGN_PREVIEW_ORIGIN_SECRET, accepted only for
// x-forwarded-host = launch-pr-<n>.<CAMPAIGN_PREVIEW_HOST_SUFFIX>; the gateway caches by both headers.
import { ORIGIN_VERIFY_HEADER } from "../../lib/originTrust"
import { readSecretKeys } from "./aws/secrets"
import { acceptedStamps, stampMatches } from "./originStamp"

export const SECRET_CACHE_MS = 60_000
export const FORWARDED_HOST_HEADER = "x-forwarded-host"
const SECRET_KEYS = [
  "CAMPAIGN_ORIGIN_SECRET",
  "CAMPAIGN_ORIGIN_SECRET_PREVIOUS",
  "CAMPAIGN_PREVIEW_ORIGIN_SECRET",
] as const
const PREVIEW_LABEL = /^launch-pr-\d+$/

interface Stamps {
  canonical: string[]
  preview: string[]
}
let cached: { stamps: Stamps; expiresAt: number } | undefined
let refreshing: Promise<Stamps> | undefined

async function stamps(): Promise<Stamps> {
  // Refresh by AGE even when the supplied stamp still matches. Otherwise a retired value can
  // keep renewing gateway allows forever. Gateway results have their own 300-second cache.
  if (cached && Date.now() < cached.expiresAt) return cached.stamps
  if (refreshing) return refreshing
  refreshing = (async () => {
    const secretId = process.env.CAMPAIGN_SECRETS_ARN
    if (!secretId) throw new Error("Origin authorizer secret is not configured")
    const values = await readSecretKeys(secretId, SECRET_KEYS)
    if (!values.CAMPAIGN_ORIGIN_SECRET?.trim()) {
      throw new Error("Origin authorizer current stamp is not configured")
    }
    const accepted: Stamps = {
      canonical: acceptedStamps(
        values.CAMPAIGN_ORIGIN_SECRET,
        values.CAMPAIGN_ORIGIN_SECRET_PREVIOUS,
      ),
      preview: acceptedStamps(values.CAMPAIGN_PREVIEW_ORIGIN_SECRET ?? ""),
    }
    cached = { stamps: accepted, expiresAt: Date.now() + SECRET_CACHE_MS }
    return accepted
  })()
  try {
    return await refreshing
  } finally {
    refreshing = undefined
  }
}

/** True when the edge says the request arrived on a prod-backed campaign preview host. */
export function isPreviewHost(host: string | undefined, suffix = process.env.CAMPAIGN_PREVIEW_HOST_SUFFIX): boolean {
  const zone = suffix?.trim().toLowerCase()
  const name = host?.trim().toLowerCase()
  if (!zone || !name || !name.endsWith(`.${zone}`)) return false
  return PREVIEW_LABEL.test(name.slice(0, -(zone.length + 1)))
}

export async function handler(event: {
  headers?: Record<string, string | undefined>
}): Promise<{ isAuthorized: boolean }> {
  const header = event.headers?.[ORIGIN_VERIFY_HEADER]
  if (!header) return { isAuthorized: false }
  let accepted: Stamps
  try {
    accepted = await stamps()
  } catch {
    // Throw on infrastructure/config errors: fail closed with a gateway 500, without caching
    // a denial of the legitimate stamp or leaking SDK errors / malformed secret contents.
    throw new Error("Origin authorizer could not load valid credentials")
  }
  if (stampMatches(header, accepted.canonical)) return { isAuthorized: true }
  return {
    isAuthorized:
      stampMatches(header, accepted.preview) &&
      isPreviewHost(event.headers?.[FORWARDED_HOST_HEADER]),
  }
}
