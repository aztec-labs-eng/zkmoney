// Prod-backed preview distribution: wallet-pr-<n> → previews/<label>/, other hosts 404. Gate = KVS
// "preview-basic-auth", no public mode. Each wallet preview carries its campaign preview under
// /launch (docs/campaign/same-origin.md): /launch/api/* and /launch/invite/* go to the prod
// campaign API with the prefix stripped, stamped with "origin-secret" (the API's
// CAMPAIGN_PREVIEW_ORIGIN_SECRET) and the viewer's host and address; the rest of /launch is the
// bundle in the preview's own prefix. Public without the credential: GET/HEAD of exactly /og.png,
// /link, /request and /launch/og.png (the crawler behind a shared link's chat card), and every
// method of /launch/api/admission/verify (the desktop wallet asks it from its own origin). Same
// list as the canonical wallet function.
// The cookie viewer-response.js issues after a header login passes the gate in place of the header.
import crypto from 'crypto';
import cf from 'cloudfront';

const kvs = cf.kvs();

const WALLET_LABEL = /^wallet-pr-\d+$/;
const PREVIEW_KEY = 'preview-basic-auth';
const ORIGIN_SECRET_KEY = 'origin-secret';
// packages/launch-campaign-web/lib/sitePath.ts
const CAMPAIGN_PATH = '/launch';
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
    if (!(await kvs.exists(key))) return null;
    return (await kvs.get(key)) || null;
  } catch (e) {
    return null;
  }
}

function remembered(request, credential) {
  const cookie = request.cookies[REMEMBER_COOKIE];
  if (!cookie) return false;
  const token = crypto.createHash('sha256').update(REMEMBER_COOKIE + ':' + credential).digest('hex');
  return cookie.value === token;
}

async function challenge(request) {
  const credential = await readKey(PREVIEW_KEY);
  if (!credential) return unavailable();
  const auth = request.headers.authorization;
  if (!(auth && auth.value === credential) && !remembered(request, credential)) {
    return {
      statusCode: 401,
      statusDescription: 'Unauthorized',
      headers: { 'www-authenticate': { value: 'Basic realm="zk.money wallet"' } },
    };
  }
  return null;
}

function isCampaignPath(uri) {
  return uri === CAMPAIGN_PATH || uri.startsWith(CAMPAIGN_PATH + '/');
}

function isCampaignApiPath(uri) {
  return uri.startsWith(CAMPAIGN_PATH + '/api/') || uri.startsWith(CAMPAIGN_PATH + '/invite/');
}

function isPublicPath(request) {
  const uri = request.uri;
  if (uri === CAMPAIGN_PATH + '/api/admission/verify') return true;
  return (request.method === 'GET' || request.method === 'HEAD') &&
    (uri === '/og.png' || uri === '/link' || uri === '/request' || uri === CAMPAIGN_PATH + '/og.png');
}

function spaRewrite(prefix, uri) {
  const lastSegment = uri.split('/').pop();
  const spa = !uri.startsWith('/assets/') && !lastSegment.includes('.');
  return prefix + (spa ? '/index.html' : uri);
}

function campaignRewrite(prefix, uri) {
  const lastSegment = uri.split('/').pop();
  const spa = uri === CAMPAIGN_PATH || uri === CAMPAIGN_PATH + '/' ||
    (!uri.startsWith(CAMPAIGN_PATH + '/assets/') && !lastSegment.includes('.'));
  return prefix + (spa ? CAMPAIGN_PATH + '/index.html' : uri);
}

async function stampForCampaignApi(event, request, host) {
  const secret = await readKey(ORIGIN_SECRET_KEY);
  if (!secret) return unavailable();
  request.headers[ORIGIN_VERIFY_HEADER] = { value: secret };
  request.headers[EDGE_VIEWER_IP_HEADER] = { value: event.viewer.ip };
  request.headers['x-forwarded-host'] = { value: host };
  delete request.headers['x-forwarded-for'];
  delete request.headers['x-vercel-ip-country'];
  delete request.headers['x-vercel-ip-city'];
  request.uri = request.uri.slice(CAMPAIGN_PATH.length);
  return request;
}

async function handler(event) {
  const request = event.request;
  const host = request.headers.host && request.headers.host.value.toLowerCase();
  const label = host ? host.split('.')[0] : '';
  if (!WALLET_LABEL.test(label)) return notFound();

  const uri = request.uri;
  if (!isPublicPath(request)) {
    const denied = await challenge(request);
    if (denied) return denied;
  }
  if (isCampaignApiPath(uri)) return stampForCampaignApi(event, request, host);
  const prefix = '/previews/' + label;
  if (isCampaignPath(uri)) request.uri = campaignRewrite(prefix, uri);
  else if (!uri.startsWith('/svc/')) request.uri = spaRewrite(prefix, uri);
  return request;
}
