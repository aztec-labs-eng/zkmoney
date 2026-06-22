import { z } from "zod"
import { JWKS_URI_HOST_ALLOWLIST } from "./constants.js"

/**
 * Discovery failure — surfaced so callers treat it as a fetch anomaly (skip + alert),
 * never as a destructive change.
 */
export class OidcDiscoveryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "OidcDiscoveryError"
  }
}

const discoveryDocSchema = z.object({
  issuer: z.string(),
  jwks_uri: z.string(),
})

/**
 * Resolve an issuer's JWKS endpoint via OIDC discovery, fail-closed.
 *
 * GETs `${issuer}/.well-known/openid-configuration`, then asserts:
 *  - the doc's `issuer` equals the configured `issuer` (OIDC Discovery §4.3),
 *  - `jwks_uri` is HTTPS and its host is on this issuer's static allowlist.
 * Any failure throws `OidcDiscoveryError`.
 */
export async function resolveJwksUri(issuer: string): Promise<string> {
  const allowlist = JWKS_URI_HOST_ALLOWLIST[issuer]
  if (!allowlist) {
    throw new OidcDiscoveryError(`No jwks_uri allowlist configured for issuer: ${issuer}`)
  }

  const url = `${issuer}/.well-known/openid-configuration`
  let response: Response
  try {
    response = await fetch(url)
  } catch (err) {
    throw new OidcDiscoveryError(`Discovery fetch failed for ${issuer}: ${String(err)}`)
  }
  if (!response.ok) {
    throw new OidcDiscoveryError(
      `Discovery fetch failed for ${issuer}: ${response.status} ${response.statusText}`,
    )
  }

  let data: unknown
  try {
    data = await response.json()
  } catch (err) {
    throw new OidcDiscoveryError(`Discovery doc unparseable for ${issuer}: ${String(err)}`)
  }

  const parsed = discoveryDocSchema.safeParse(data)
  if (!parsed.success) {
    throw new OidcDiscoveryError(`Discovery doc malformed for ${issuer}: ${parsed.error.message}`)
  }
  const doc = parsed.data

  if (doc.issuer !== issuer) {
    throw new OidcDiscoveryError(
      `Discovery doc issuer mismatch: expected ${issuer}, got ${doc.issuer}`,
    )
  }

  let jwksUrl: URL
  try {
    jwksUrl = new URL(doc.jwks_uri)
  } catch {
    throw new OidcDiscoveryError(`Invalid jwks_uri for ${issuer}: ${doc.jwks_uri}`)
  }

  if (jwksUrl.protocol !== "https:") {
    throw new OidcDiscoveryError(`jwks_uri must be HTTPS for ${issuer}: ${doc.jwks_uri}`)
  }
  if (!allowlist.includes(jwksUrl.host)) {
    throw new OidcDiscoveryError(
      `jwks_uri host off-allowlist for ${issuer}: ${jwksUrl.host} (allowed: ${allowlist.join(", ")})`,
    )
  }

  return doc.jwks_uri
}
