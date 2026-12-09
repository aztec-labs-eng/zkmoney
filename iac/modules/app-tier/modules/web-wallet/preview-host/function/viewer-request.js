// Prod-backed wallet previews: wallet-pr-<n> → previews/<label>/; the RP host answers only its
// well-known documents, ungated; other hosts 404.
// KVS "preview-basic-auth" arms the gate. Link cards, the wallet icons and the Home Screen app's
// files bypass it.
// The cookie viewer-response.js issues after a header login also passes the gate.
import crypto from 'crypto';
import cf from 'cloudfront';

const kvs = cf.kvs();

const WALLET_LABEL = /^wallet-pr-\d+$/;
const RP_HOST = '${rp_host}';
const WELL_KNOWN = ${well_known};
// Same patterns as the canonical wallet function.
const PAY_PAGE = /^\/pay\/[A-Za-z0-9_-]+$/;
const HOME_SCREEN_FILE = /^\/(manifest\.webmanifest|apple-touch-icon\.png|icon-(192|512)\.png|startup\/\d+x\d+\.png)$/;
const BASIC_AUTH_REQUIRED = '${basic_auth_required}' !== 'false';
const PREVIEW_KEY = 'preview-basic-auth';
// Name and derivation match viewer-response.js; viewer-request.test.mjs fails when they drift.
const REMEMBER_COOKIE = '__Host-basic-auth';

function notFound() {
  return { statusCode: 404, statusDescription: 'Not Found' };
}

function unavailable() {
  return { statusCode: 503, statusDescription: 'Service Unavailable' };
}

async function readKey(key) {
  try {
    if (!(await kvs.exists(key))) return { state: 'missing' };
    const value = await kvs.get(key);
    return value ? { state: 'present', value } : { state: 'unavailable' };
  } catch (e) {
    return { state: 'unavailable' };
  }
}

function remembered(request, credential) {
  const cookie = request.cookies[REMEMBER_COOKIE];
  if (!cookie) return false;
  const token = crypto.createHash('sha256').update(REMEMBER_COOKIE + ':' + credential).digest('hex');
  return cookie.value === token;
}

async function challenge(request, realm) {
  const credentialState = await readKey(PREVIEW_KEY);
  if (credentialState.state === 'missing' && !BASIC_AUTH_REQUIRED) return null;
  if (credentialState.state !== 'present') return unavailable();
  const credential = credentialState.value;
  const auth = request.headers.authorization;
  if (!(auth && auth.value === credential) && !remembered(request, credential)) {
    return {
      statusCode: 401,
      statusDescription: 'Unauthorized',
      headers: { 'www-authenticate': { value: 'Basic realm="' + realm + '"' } },
    };
  }
  return null;
}

function isWalletLinkPreview(request) {
  const uri = request.uri;
  return (request.method === 'GET' || request.method === 'HEAD') &&
    (uri === '/og.png' || uri === '/favicon.png' || uri === '/link' || uri === '/request' ||
      uri === '/split' || PAY_PAGE.test(uri) || HOME_SCREEN_FILE.test(uri));
}

function spaRewrite(prefix, uri) {
  const lastSegment = uri.split('/').pop();
  const spa = !uri.startsWith('/assets/') && !lastSegment.includes('.');
  return prefix + (spa ? '/index.html' : uri);
}

function walletRewrite(prefix, uri) {
  if (PAY_PAGE.test(uri)) return prefix + '/pay.html';
  return uri === '/link' || uri === '/request' || uri === '/split' ? prefix + uri + '.html' : spaRewrite(prefix, uri);
}

async function wallet(request, label) {
  const uri = request.uri;
  if (uri.startsWith('/api/') || uri.startsWith('/invite/')) return notFound();
  if (!isWalletLinkPreview(request)) {
    const denied = await challenge(request, 'zk.money wallet');
    if (denied) return denied;
  }
  if (!uri.startsWith('/svc/')) request.uri = walletRewrite('/previews/' + label, uri);
  return request;
}

function wellKnown(request) {
  const document = WELL_KNOWN[request.uri];
  if (!document) return notFound();
  return {
    statusCode: 200,
    headers: { 'content-type': { value: 'application/json' } },
    body: request.method === 'HEAD' ? '' : document,
  };
}

async function handler(event) {
  const request = event.request;
  const host = request.headers.host && request.headers.host.value.toLowerCase();
  if (host === RP_HOST) return wellKnown(request);
  const label = host ? host.split('.')[0] : '';
  if (WALLET_LABEL.test(label)) return wallet(request, label);
  return notFound();
}
