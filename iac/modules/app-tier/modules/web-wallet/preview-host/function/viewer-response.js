// Per-path response headers (a response-headers policy binds to a path pattern, and every wallet
// host's paths arrive rewritten under its own previews/ prefix): the wallet's pages get the
// canonical wallet's set; the campaign's, under <prefix>/launch/, get the campaign's
// (iac/modules/app-tier/modules/web-wallet/main.tf carries the same two sets for the canonical
// distributions). The campaign API's answers pass through untouched.
//
// Every host: a request carrying basic-auth credentials is answered with a long-lived cookie holding
// their hash, because browsers forget the credentials when they quit. No credential is read here.
// The cookie is a pure function of a header the viewer already holds, so issuing it grants nothing:
// viewer-request.js alone decides whether it matches the stored credential.
import crypto from 'crypto';

const WALLET_LABEL = /^wallet-pr-\d+$/;
// packages/launch-campaign-web/lib/sitePath.ts
const CAMPAIGN_PATH = '/launch';
const CAMPAIGN_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https: wss:",
  "frame-src https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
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
  rememberLogin(request, response);
  const host = request.headers.host && request.headers.host.value.toLowerCase();
  const label = host ? host.split('.')[0] : '';
  if (!WALLET_LABEL.test(label)) return response;

  const headers = response.headers;
  headers['x-content-type-options'] = { value: 'nosniff' };
  headers['referrer-policy'] = { value: 'no-referrer' };
  headers['x-frame-options'] = { value: 'DENY' };
  const campaignPrefix = '/previews/' + label + CAMPAIGN_PATH;
  if (request.uri === campaignPrefix || request.uri.startsWith(campaignPrefix + '/')) {
    headers['content-security-policy'] = { value: CAMPAIGN_CSP };
    headers['permissions-policy'] = { value: 'camera=(), microphone=(), geolocation=(), payment=()' };
    return response;
  }
  if (request.uri.startsWith('/api/') || request.uri.startsWith('/invite/')) return response;
  headers['cross-origin-opener-policy'] = { value: 'same-origin' };
  headers['cross-origin-embedder-policy'] = { value: 'require-corp' };
  headers['permissions-policy'] = { value: 'camera=(self), microphone=(), geolocation=(), payment=()' };
  return response;
}
