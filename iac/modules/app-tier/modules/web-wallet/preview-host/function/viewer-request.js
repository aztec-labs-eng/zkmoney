// Prod-backed preview distribution: wallet-pr-<n> → previews/<label>/, launch-pr-<n> →
// campaign/previews/<label>/, other hosts 404. KVS "preview-basic-auth" arms the gate. Campaign
// hosts mirror iac/launch-campaign's edge (admission/card/unsubscribe paths ungated, API requests stamped with
// "origin-secret"); wallet hosts exempt GET/HEAD of exactly /og.png, /favicon.png, /link, /request and
// /pay/<tag> for the crawler behind a shared link's chat card and the wallet app fetching the WalletConnect
// icon (same list as the canonical wallet function). Wallet /link, /request and /pay/<tag> serve link.html,
// request.html and pay.html, as on the canonical host. Cross-app paths 404.
// The cookie viewer-response.js issues after a header login passes the gate in place of the header.
import crypto from 'crypto';
import cf from 'cloudfront';

const kvs = cf.kvs();

const WALLET_LABEL = /^wallet-pr-\d+$/;
const CAMPAIGN_LABEL = /^launch-pr-\d+$/;
// Same pattern as the canonical wallet function.
const PAY_PAGE = /^\/pay\/[A-Za-z0-9_-]+$/;
const BASIC_AUTH_REQUIRED = '${basic_auth_required}' !== 'false';
const PREVIEW_KEY = 'preview-basic-auth';
const ORIGIN_SECRET_KEY = 'origin-secret';
// Same names as packages/launch-campaign-web/lib/originTrust.ts.
const ORIGIN_VERIFY_HEADER = 'x-campaign-origin-verify';
const EDGE_VIEWER_IP_HEADER = 'x-campaign-viewer-ip';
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

function isCampaignApiPath(uri) {
  return uri.startsWith('/api/') || uri.startsWith('/invite/');
}

function isCampaignPublicPath(request) {
  const uri = request.uri;
  if (uri === '/api/reminders/unsubscribe') return request.method === 'GET' || request.method === 'POST';
  return (
    uri === '/og.png' ||
    uri === '/api/admission/verify' ||
    uri === '/api/registration/claimed' ||
    uri.startsWith('/api/og-images/')
  );
}

function isWalletLinkPreview(request) {
  const uri = request.uri;
  return (request.method === 'GET' || request.method === 'HEAD') &&
    (uri === '/og.png' || uri === '/favicon.png' || uri === '/link' || uri === '/request' ||
      PAY_PAGE.test(uri));
}

function spaRewrite(prefix, uri) {
  const lastSegment = uri.split('/').pop();
  const spa = !uri.startsWith('/assets/') && !lastSegment.includes('.');
  return prefix + (spa ? '/index.html' : uri);
}

function walletRewrite(prefix, uri) {
  if (PAY_PAGE.test(uri)) return prefix + '/pay.html';
  return uri === '/link' || uri === '/request' ? prefix + uri + '.html' : spaRewrite(prefix, uri);
}

async function wallet(request, label) {
  const uri = request.uri;
  if (isCampaignApiPath(uri)) return notFound();
  if (!isWalletLinkPreview(request)) {
    const denied = await challenge(request, 'zk.money wallet');
    if (denied) return denied;
  }
  if (!uri.startsWith('/svc/')) request.uri = walletRewrite('/previews/' + label, uri);
  return request;
}

async function campaign(event, request, label, host) {
  const uri = request.uri;
  if (uri.startsWith('/svc/')) return notFound();
  if (!isCampaignPublicPath(request)) {
    const denied = await challenge(request, 'zk.money launch campaign');
    if (denied) return denied;
  }
  if (isCampaignApiPath(uri)) {
    const secret = await readKey(ORIGIN_SECRET_KEY);
    if (secret.state !== 'present') return unavailable();
    request.headers[ORIGIN_VERIFY_HEADER] = { value: secret.value };
    request.headers[EDGE_VIEWER_IP_HEADER] = { value: event.viewer.ip };
    request.headers['x-forwarded-host'] = { value: host };
    delete request.headers['x-forwarded-for'];
    delete request.headers['x-vercel-ip-country'];
    delete request.headers['x-vercel-ip-city'];
    return request;
  }
  request.uri = spaRewrite('/campaign/previews/' + label, uri);
  return request;
}

async function handler(event) {
  const request = event.request;
  const host = request.headers.host && request.headers.host.value.toLowerCase();
  const label = host ? host.split('.')[0] : '';
  if (WALLET_LABEL.test(label)) return wallet(request, label);
  if (CAMPAIGN_LABEL.test(label)) return campaign(event, request, label, host);
  return notFound();
}
