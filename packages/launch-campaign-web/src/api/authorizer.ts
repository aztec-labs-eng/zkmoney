// API Gateway HTTP API REQUEST authorizer (payload 2.0, simple responses). This bundle must not
// import API bootstrap, DB, or proof verification. Never log the event or secret document.
// Two stamps: CAMPAIGN_ORIGIN_SECRET (any host) and CAMPAIGN_PREVIEW_ORIGIN_SECRET, accepted only for
// x-forwarded-host = launch-pr-<n>.<CAMPAIGN_PREVIEW_HOST_SUFFIX>; the gateway caches by both headers.
import { ORIGIN_VERIFY_HEADER } from "../../lib/originTrust"
import { readSecretKeys } from "./aws/secrets"
import { acceptedStamps, originStampMatches, stampsOverlap } from "./originStamp"

export const SECRET_CACHE_MS = 60_000
export const FORWARDED_HOST_HEADER = "x-forwarded-host"
const SECRET_KEYS = [
  "CAMPAIGN_ORIGIN_SECRET",
  "CAMPAIGN_ORIGIN_SECRET_PREVIOUS",
  "CAMPAIGN_PREVIEW_ORIGIN_SECRET",
] as const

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
    if (stampsOverlap(accepted.canonical, accepted.preview)) {
      throw new Error("Preview and canonical origin stamps must be distinct")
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
  return {
    isAuthorized: originStampMatches(
      header,
      event.headers?.[FORWARDED_HOST_HEADER],
      accepted.canonical,
      accepted.preview,
      process.env.CAMPAIGN_PREVIEW_HOST_SUFFIX,
    ),
  }
}
