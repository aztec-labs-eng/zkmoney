// Viewer-request function for the web-wallet distribution: basic auth + preview-host routing +
// the SPA rewrite. Terraform renders it with `templatefile`: `wallet_hostname` below is the tier's
// one wallet alias (the only host besides *.cloudfront.net that serves the bucket root).
//
// Basic auth: the credential lives in the associated KeyValueStore (key "basic-auth", value
// "Basic <base64(user:pass)>"); the whole Authorization header is string-compared, so no decode
// runs here. A missing or unreadable key fails closed while BASIC_AUTH_REQUIRED is true. Intentional
// public launch is a two-step operation: apply BASIC_AUTH_REQUIRED=false while the existing key
// keeps the curtain armed, then delete the key.
//
// Remembered logins: browsers forget basic-auth credentials when they quit, so viewer-response.js
// answers a header login with a long-lived cookie holding a hash of the credential, and that cookie
// passes the gate in place of the header. It is read only while a credential exists, so it never
// arms or disarms the curtain, and replacing the credential revokes it.
//
// Link previews: a shared link lands in a chat as /link#…, /request#… or /pay/<tag>, and the
// crawler behind the card fetches the path alone with no way to answer a challenge. Wallet apps
// fetch the WalletConnect icon the same way. GET and HEAD of exactly /link, /request, /pay/<tag>,
// the card image /og.png and /favicon.png are public on the wallet alias and its previews. The
// pages are the SPA's link.html, request.html and pay.html, whose scripts stay gated; /claim,
// everything else under these paths, other methods, the bare CloudFront hostname and unknown
// aliases keep the gate.
//
// Metrics ingestion: only POST /svc/usage/events and /svc/usage/error-reports on the exact wallet
// alias are public. Campaign and paylink requests omit credentials; campaign previews also send
// to this alias. The proxy still enforces its route allowlist and adds the ingest key server-side.
// Other methods, service paths, and preview hosts keep their basic-auth gate.
//
// Preview hosts: a wallet-pr-<n>.<zone> host (reachable via the distribution's wildcard alias)
// shares the canonical gate and serves the bucket's previews/wallet-pr-<n>/ prefix — every URI
// except /svc/* is prefixed, so the bundle's absolute /assets/ paths resolve inside the preview
// without a Vite base change.
// The wallet alias itself (and the bare *.cloudfront.net domain) serves the bucket root; any other
// host the wildcard alias catches (a typo, a stray subdomain, one whose left-most label happens to
// be "wallet") 404s rather than mirror the wallet on an arbitrary origin under the passkey RP.
//
// Zone apex: when the tier lists Android apps or serves short links, its zone apex is an alias too.
// It answers GET/HEAD /.well-known/assetlinks.json publicly: Credential Manager reads it to accept
// those apps' passkeys for the RP. With short links on, GET/HEAD /p, /r, /connect and /pay/<tag>
// redirect to the wallet alias's /link, /request, /connect and /pay/<tag>; the browser carries the
// #fragment, which never reaches here. Every other path on it 404s.
//
// SPA rewrite: extension-less paths outside /svc/ and /assets/ rewrite to index.html, except
// exactly /link, /request and /pay/<tag>, which rewrite to link.html, request.html and pay.html:
// copies of index.html whose card describes a shared link (packages/web-wallet/socialPreview.ts). Paths that look like
// files must 404 when missing, never serve index.html — index.html where sqlite3.wasm was expected
// hangs the PXE boot (iac/docs/web-wallet-hosting.md, "Serving contract").
import crypto from 'crypto';
import cf from 'cloudfront';

const kvs = cf.kvs();

const PREVIEW_LABEL = /^wallet-pr-\d+$/;
// One pay page per tag (packages/web-wallet/socialPreview.ts PAY_PAGE_PATH).
const PAY_PAGE = /^\/pay\/[A-Za-z0-9_-]+$/;
const WALLET_HOSTNAME = '${wallet_hostname}';
const BASIC_AUTH_REQUIRED = ${basic_auth_required};
const RP_HOSTNAME = '${rp_hostname}';
const ASSET_LINKS = ${asset_links};
const APEX_LINKS = ${apex_links};
// Short link path on the apex -> the wallet page that opens it (packages/web-wallet shortLinks.ts).
const APEX_LINK_PAGES = { '/p': '/link', '/r': '/request', '/connect': '/connect' };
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
      PAY_PAGE.test(uri));
}

function spaPage(uri) {
  if (PAY_PAGE.test(uri)) return '/pay.html';
  return uri === '/link' || uri === '/request' ? uri + '.html' : '/index.html';
}

function isTwitterCardRequest(request, host) {
  const agent = request.headers['user-agent'];
  return host === WALLET_HOSTNAME && request.uri === '/' &&
    (request.method === 'GET' || request.method === 'HEAD') &&
    !!agent && /Twitterbot/i.test(agent.value);
}

function twitterCard(request) {
  const origin = 'https://' + WALLET_HOSTNAME;
  const body = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<title>zk.money</title>',
    '<meta property="og:site_name" content="zk.money">',
    '<meta property="og:type" content="website">',
    '<meta property="og:title" content="zk.money">',
    '<meta property="og:description" content="Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.">',
    '<meta property="og:url" content="' + origin + '/">',
    '<meta property="og:image" content="' + origin + '/og.png">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="zk.money">',
    '<meta name="twitter:description" content="Join zk.money to send or receive crypto privately. Open source, self-custodial, built on Ethereum.">',
    '<meta name="twitter:image" content="' + origin + '/og.png">',
    '</head><body></body></html>',
  ].join('');
  return {
    statusCode: 200,
    headers: { 'content-type': { value: 'text/html; charset=utf-8' } },
    body: request.method === 'HEAD' ? '' : body,
  };
}

function robotsTxt(request) {
  return {
    statusCode: 200,
    headers: { 'content-type': { value: 'text/plain; charset=utf-8' } },
    body: request.method === 'HEAD' ? '' : 'User-agent: *\nAllow: /\n',
  };
}

function assetLinks(request) {
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (!read || request.uri !== '/.well-known/assetlinks.json') {
    return { statusCode: 404, statusDescription: 'Not Found' };
  }
  return {
    statusCode: 200,
    headers: { 'content-type': { value: 'application/json' } },
    body: request.method === 'HEAD' ? '' : ASSET_LINKS,
  };
}

function query(parts) {
  return parts.length ? '?' + parts.join('&') : '';
}

// utm_* tags ride the redirect so the wallet can attribute the visit; no other parameter does.
function utmParams(querystring) {
  const parts = [];
  for (const name in querystring || {}) {
    if (name.startsWith('utm_')) parts.push(name + '=' + querystring[name].value);
  }
  return parts;
}

function apexHost(request) {
  const read = request.method === 'GET' || request.method === 'HEAD';
  const uri = request.uri;
  const page = APEX_LINK_PAGES[uri] || (PAY_PAGE.test(uri) ? uri : '');
  if (!APEX_LINKS || !read || !page) return assetLinks(request);
  return {
    statusCode: 302,
    statusDescription: 'Found',
    headers: {
      location: { value: 'https://' + WALLET_HOSTNAME + page + query(utmParams(request.querystring)) },
      'cache-control': { value: 'no-store' },
    },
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

  if (!!RP_HOSTNAME && host === RP_HOSTNAME) return apexHost(request);

  if (host === WALLET_HOSTNAME && uri === '/robots.txt' &&
    (request.method === 'GET' || request.method === 'HEAD')) {
    return robotsTxt(request);
  }

  const publicMetrics = !!WALLET_HOSTNAME && host === WALLET_HOSTNAME && request.method === 'POST' &&
    (uri === '/svc/usage/events' || uri === '/svc/usage/error-reports');
  const servesWallet = (!!WALLET_HOSTNAME && host === WALLET_HOSTNAME) || preview;
  const publicPreview = servesWallet && isLinkPreview(request);
  if (!publicMetrics && !publicPreview) {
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
