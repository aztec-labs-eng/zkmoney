// OIDC issuers the oracle tracks.
export const GOOGLE_OIDC_ISSUER = "https://accounts.google.com"
export const APPLE_OIDC_ISSUER = "https://appleid.apple.com"

// Per-issuer static allowlist of hosts a discovered `jwks_uri` may point at.
// Google's `jwks_uri` is cross-origin to its issuer (`www.googleapis.com` vs
// `accounts.google.com`), so a same-origin / eTLD+1 check rejects Google —
// the allowlist is keyed per issuer instead. Re-checked on every refresh.
export const JWKS_URI_HOST_ALLOWLIST: Record<string, readonly string[]> = {
  [GOOGLE_OIDC_ISSUER]: ["www.googleapis.com"],
  [APPLE_OIDC_ISSUER]: ["appleid.apple.com"],
}
