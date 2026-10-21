// Wallet previews get the canonical wallet's isolation headers and remember successful basic-auth logins.
// viewer-request.js checks the cookie against the stored credential.
import crypto from 'crypto';

const WALLET_LABEL = /^wallet-pr-\d+$/;
// Name and derivation match viewer-request.js.
const REMEMBER_COOKIE = '__Host-basic-auth';
const REMEMBER_ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000';

function rememberLogin(request, response) {
  const auth = request.headers.authorization;
  if (!auth || !auth.value.startsWith('Basic ') || response.statusCode >= 400) return;
  const token = crypto.createHash('sha256').update(REMEMBER_COOKIE + ':' + auth.value).digest('hex');
  const cookie = request.cookies[REMEMBER_COOKIE];
  if (!cookie || cookie.value !== token) {
    response.cookies[REMEMBER_COOKIE] = { value: token, attributes: REMEMBER_ATTRIBUTES };
  }
}

function handler(event) {
  const request = event.request;
  const response = event.response;
  const host = request.headers.host && request.headers.host.value.toLowerCase();
  const label = host ? host.split('.')[0] : '';
  if (!WALLET_LABEL.test(label)) return response;
  rememberLogin(request, response);

  const headers = response.headers;
  headers['cross-origin-opener-policy'] = { value: 'same-origin' };
  headers['cross-origin-embedder-policy'] = { value: 'require-corp' };
  headers['permissions-policy'] = { value: 'camera=(self), microphone=(), geolocation=(), payment=()' };
  headers['x-content-type-options'] = { value: 'nosniff' };
  headers['referrer-policy'] = { value: 'no-referrer' };
  headers['x-frame-options'] = { value: 'DENY' };
  return response;
}
