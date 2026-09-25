// The invite host's basic-auth curtain lives in its CloudFront function
// (iac/launch-campaign/function/viewer-request.js.tftpl); these are the names its test checks the
// template against.

export const BASIC_AUTH_CHALLENGE = 'Basic realm="zk.money launch campaign"'

// The one-year remember-login cookie the edge issues (function/viewer-response.js).
export const BASIC_AUTH_COOKIE = "__Host-basic-auth"

/** Paths that must answer without credentials even when the gate is on: card images fetched by
 * link-preview crawlers, plus the desktop wallet's cross-origin, signature-authenticated admission
 * check. */
export function isPublicBasicAuthPath(pathname: string): boolean {
  if (pathname === "/og.png" || pathname === "/api/admission/verify") return true
  return pathname.startsWith("/api/og-images/")
}
