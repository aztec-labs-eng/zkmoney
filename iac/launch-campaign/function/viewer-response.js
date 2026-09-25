// Remembers a basic-auth login on the site, preview and invite distributions. Browsers forget
// basic-auth credentials when they quit; a request carrying them is answered with a long-lived
// cookie holding their hash, which viewer-request.js.tftpl accepts in place of the header.
//
// No credential is read here. The cookie is a pure function of a header the viewer already holds,
// so issuing it grants nothing: the viewer-request function alone decides whether it matches the
// stored credential, and a cookie minted from any other header is inert.
import crypto from "crypto"

// Name and derivation match viewer-request.js.tftpl.
const REMEMBER_COOKIE = "__Host-basic-auth"
const REMEMBER_ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000"

// The wallet is cross-origin isolated (COEP require-corp), so the hand-off key page it frames must
// opt in (packages/launch-campaign-web/vite.config.ts sends the same in dev). The page posts only to
// the wallet origin its build bakes; frame-ancestors keeps sites outside zk.money from framing it.
const HANDOFF_KEY_PAGE = "/handoff-key.html"
const HANDOFF_KEY_HEADERS = {
  "cross-origin-embedder-policy": "require-corp",
  "cross-origin-resource-policy": "same-site",
  "content-security-policy": "frame-ancestors https://*.zk.money",
}

function handler(event) {
  const request = event.request
  const response = event.response
  // A preview's URI is already rewritten under /previews/<label>/.
  if (request.uri.endsWith(HANDOFF_KEY_PAGE)) {
    for (const name in HANDOFF_KEY_HEADERS)
      response.headers[name] = { value: HANDOFF_KEY_HEADERS[name] }
  }
  const authorization = request.headers.authorization
  if (!authorization || !authorization.value.startsWith("Basic ") || response.statusCode >= 400) {
    return response
  }
  const token = crypto
    .createHash("sha256")
    .update(REMEMBER_COOKIE + ":" + authorization.value)
    .digest("hex")
  const cookie = request.cookies[REMEMBER_COOKIE]
  if (!cookie || cookie.value !== token) {
    response.cookies[REMEMBER_COOKIE] = { value: token, attributes: REMEMBER_ATTRIBUTES }
  }
  return response
}
