import crypto from 'crypto';
import cf from 'cloudfront';

const kvs = cf.kvs();

const PREVIEW_LABEL = /^wallet-pr-\d+$/;
// One pay page per tag (packages/web-wallet/socialPreview.ts PAY_PAGE_PATH).
const PAY_PAGE = /^\/pay\/[A-Za-z0-9_-]+$/;
// Fetched without the login to add the wallet to a Home Screen (packages/web-wallet/basicAuth.ts).
const HOME_SCREEN_FILE = /^\/(manifest\.webmanifest|apple-touch-icon\.png|icon-(192|512)\.png|startup\/\d+x\d+\.png)$/;
const WALLET_HOSTNAME = '${wallet_hostname}';
const BASIC_AUTH_REQUIRED = ${basic_auth_required};
const WELL_KNOWN = ${well_known};
const CREDENTIAL_KEY = 'basic-auth';
// Name and derivation match viewer-response.js; viewer-request.test.mjs fails when they drift.
const REMEMBER_COOKIE = '__Host-basic-auth';

function unavailable() {
  return { statusCode: 503, statusDescription: 'Service Unavailable' };
}

async function readCredential() {
  try {
    if (!(await kvs.exists(CREDENTIAL_KEY))) return { state: 'missing' };
    const value = await kvs.get(CREDENTIAL_KEY);
    return value ? { state: 'present', value } : { state: 'unavailable' };
  } catch (e) {
    return { state: 'unavailable' };
  }
}

function isLinkPreview(request) {
  const uri = request.uri;
  return (request.method === 'GET' || request.method === 'HEAD') &&
    (uri === '/og.png' || uri === '/favicon.png' || uri === '/link' || uri === '/request' ||
      uri === '/split' || PAY_PAGE.test(uri) || HOME_SCREEN_FILE.test(uri));
}

function spaPage(uri) {
  if (PAY_PAGE.test(uri)) return '/pay.html';
  return uri === '/link' || uri === '/request' || uri === '/split' ? uri + '.html' : '/index.html';
}

function isTwitterCardRequest(request, host) {
  const agent = request.headers['user-agent'];
  return host === WALLET_HOSTNAME && request.uri === '/' &&
    (request.method === 'GET' || request.method === 'HEAD') &&
    !!agent && /Twitterbot/i.test(agent.value);
}

function twitterCard(request) {
  const origin = 'https://' + WALLET_HOSTNAME;
  const image = (WALLET_HOSTNAME === 'wallet.zk.money' ? 'https://zk.money' : origin) + '/og.png';
  const body = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<title>zk.money</title>',
    '<meta property="og:site_name" content="zk.money">',
    '<meta property="og:type" content="website">',
    '<meta property="og:title" content="zk.money">',
    '<meta property="og:description" content="Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.">',
    '<meta property="og:url" content="' + origin + '/">',
    '<meta property="og:image" content="' + image + '">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="zk.money">',
    '<meta name="twitter:description" content="Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.">',
    '<meta name="twitter:image" content="' + image + '">',
    '</head><body></body></html>',
  ].join('');
  return {
    statusCode: 200,
    headers: { 'content-type': { value: 'text/html; charset=utf-8' } },
    body: request.method === 'HEAD' ? '' : body,
  };
}

function wellKnown(request, document) {
  return {
    statusCode: 200,
    headers: { 'content-type': { value: 'application/json' } },
    body: request.method === 'HEAD' ? '' : document,
  };
}

function robotsTxt(request) {
  return {
    statusCode: 200,
    headers: { 'content-type': { value: 'text/plain; charset=utf-8' } },
    body: request.method === 'HEAD' ? '' : 'User-agent: *\nAllow: /\n',
  };
}

function remembered(request, credential) {
  const cookie = request.cookies[REMEMBER_COOKIE];
  if (!cookie) return false;
  const token = crypto.createHash('sha256').update(REMEMBER_COOKIE + ':' + credential).digest('hex');
  return cookie.value === token;
}

async function handler(event) {
  const request = event.request;
  const host = request.headers.host && request.headers.host.value;
  const label = host ? host.split('.')[0] : '';
  const uri = request.uri;
  const preview = PREVIEW_LABEL.test(label);

  if (host === WALLET_HOSTNAME && uri === '/robots.txt' &&
    (request.method === 'GET' || request.method === 'HEAD')) {
    return robotsTxt(request);
  }
  // Apple's CDN and Android's verifier fetch these without a credential, so they answer before the gate.
  const document = host === WALLET_HOSTNAME && WELL_KNOWN[uri];
  if (document && (request.method === 'GET' || request.method === 'HEAD')) {
    return wellKnown(request, document);
  }

  // Callers that hold no credential post here: the marketing and docs pages, and the mobile and
  // desktop apps.
  const publicPost = !!WALLET_HOSTNAME && host === WALLET_HOSTNAME && request.method === 'POST' &&
    (uri === '/svc/usage/events' || uri === '/svc/usage/error-reports' ||
      uri === '/svc/predicate/v2/attestation');
  // Token prices and market figures are public data, and the desktop app reads them with no
  // credential.
  const publicPrices = !!WALLET_HOSTNAME && host === WALLET_HOSTNAME && request.method === 'GET' &&
    (uri.startsWith('/svc/prices/') || uri.startsWith('/svc/market/'));
  const servesWallet = (!!WALLET_HOSTNAME && host === WALLET_HOSTNAME) || preview;
  const publicPreview = servesWallet && isLinkPreview(request);
  if (!publicPost && !publicPrices && !publicPreview) {
    const credential = await readCredential();
    if (credential.state === 'unavailable') return unavailable();
    if (credential.state === 'missing' && BASIC_AUTH_REQUIRED) return unavailable();
    if (credential.state === 'present') {
      const auth = request.headers.authorization;
      if (!(auth && auth.value === credential.value) && !remembered(request, credential.value)) {
        if (isTwitterCardRequest(request, host)) return twitterCard(request);
        return {
          statusCode: 401,
          statusDescription: 'Unauthorized',
          headers: {
            'www-authenticate': { value: 'Basic realm="zk.money wallet"' },
          },
        };
      }
    }
  }

  let prefix = '';
  if (host) {
    if (preview) {
      prefix = '/previews/' + label;
    } else if (host !== WALLET_HOSTNAME && !host.endsWith('.cloudfront.net')) {
      return { statusCode: 404, statusDescription: 'Not Found' };
    }
  }

  if (uri.startsWith('/svc/')) {
    // Overwrites any client copy: upstream rate limits key on the address the edge saw.
    request.headers['x-obsidion-viewer-ip'] = { value: event.viewer.ip };
  } else {
    const lastSegment = uri.split('/').pop();
    const spa = !uri.startsWith('/assets/') && !lastSegment.includes('.');
    request.uri = prefix + (spa ? spaPage(uri) : uri);
  }
  return request;
}
