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

function handler(event) {
  const request = event.request
  const response = event.response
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
