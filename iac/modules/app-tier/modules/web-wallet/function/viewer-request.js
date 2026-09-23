// Viewer-request function for the web-wallet distribution: basic auth + preview-host routing +
// the SPA rewrite. Terraform renders it with `templatefile`: `wallet_hostname` below is the tier's
// one wallet alias (the only host besides *.cloudfront.net that serves the bucket root);
// `canonical_hostname` is the same alias when a campaign origin is configured, else empty.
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
// Preview hosts never disarm: they serve PR-authored bundles under the tier's passkey RP, so they
// read their own key "preview-basic-auth" (falling back to "basic-auth" only while that key still
// exists) and 503 without one regardless of BASIC_AUTH_REQUIRED. Deleting the canonical key at
// launch therefore opens the canonical host alone.
//
// The bridge exemption: /bridge.html on a host that serves a wallet — the canonical one, or a preview. It
// is the page the launch campaign frames to hand a key over, and a frame cannot answer a 401: the
// browser renders the challenge as an opaque document, so the campaign's postMessage is refused
// and the hand-off silently falls back to a second passkey prompt. A preview needs the exemption
// for the same reason the canonical host does, and admits no more: the page only accepts messages
// from the campaign origin its own build names. The bare CloudFront hostname and unknown aliases
// stay gated on that path.
//
// Link previews: a shared link lands in a chat as /link#… or /request#…, and the crawler behind
// the card fetches the path alone with no way to answer a challenge. GET and HEAD of exactly
// /link, /request and the card image /og.png are public on the wallet alias and its previews —
// the alias itself, not the campaign hostname, so a tier without a campaign still previews. The
// pages are the SPA's index.html, whose scripts stay gated; /claim, everything under the three
// paths, other methods, the bare CloudFront hostname and unknown aliases keep the gate.
//
// Metrics ingestion: only POST /svc/usage/events and /svc/usage/error-reports on the exact wallet
// alias are public. Campaign and paylink requests omit credentials; campaign previews also send
// to this alias. The proxy still enforces its route allowlist and adds the ingest key server-side.
// Other methods, service paths, and preview hosts keep their basic-auth gate.
//
// Preview hosts: a wallet-pr-<n>.<zone> host (reachable via the distribution's wildcard alias)
// serves the bucket's previews/wallet-pr-<n>/ prefix — every URI except /svc/* is prefixed, so
// the bundle's absolute /assets/ paths resolve inside the preview without a Vite base change.
// The wallet alias itself (and the bare *.cloudfront.net domain) serves the bucket root; any other
// host the wildcard alias catches (a typo, a stray subdomain, one whose left-most label happens to
// be "wallet") 404s rather than mirror the wallet on an arbitrary origin under the passkey RP.
//
// SPA rewrite: extension-less paths outside /svc/ and /assets/ rewrite to index.html. Paths
// that look like files must 404 when missing, never serve index.html — index.html where
// sqlite3.wasm was expected hangs the PXE boot (docs/deploy-runbook.md §3.1).
import crypto from 'crypto';
import cf from 'cloudfront';

const kvs = cf.kvs();

const PREVIEW_LABEL = /^wallet-pr-\d+$/;
const BRIDGE_PATH = '/bridge.html';
const WALLET_HOSTNAME = '${wallet_hostname}';
const CANONICAL_HOSTNAME = '${canonical_hostname}';
const BASIC_AUTH_REQUIRED = ${basic_auth_required};
const CANONICAL_KEY = 'basic-auth';
const PREVIEW_KEY = 'preview-basic-auth';
// Name and derivation match viewer-response.js; viewer-request.test.mjs fails when they drift.
const REMEMBER_COOKIE = '__Host-basic-auth';

function unavailable() {
  return { statusCode: 503, statusDescription: 'Service Unavailable' };
}

async function readCredential(key) {
  try {
    if (!(await kvs.exists(key))) return { state: 'missing' };
    const value = await kvs.get(key);
    return value ? { state: 'present', value } : { state: 'unavailable' };
  } catch (e) {
    return { state: 'unavailable' };
  }
}

// A preview host's own key wins outright; the canonical key is only consulted while the preview
// key is absent, so seeding it can precede the launch that deletes the canonical one.
async function readBasicAuthCredential(preview) {
  if (!preview) return readCredential(CANONICAL_KEY);
  const own = await readCredential(PREVIEW_KEY);
  return own.state === 'missing' ? readCredential(CANONICAL_KEY) : own;
}

function isLinkPreview(request) {
  const uri = request.uri;
  return (request.method === 'GET' || request.method === 'HEAD') &&
    (uri === '/og.png' || uri === '/link' || uri === '/request');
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

  // Empty canonical means no campaign is configured for the tier, so there is no hand-off to
  // exempt for the bridge — previews included.
  const walletHost = !!CANONICAL_HOSTNAME && (host === CANONICAL_HOSTNAME || preview);
  const publicMetrics = !!WALLET_HOSTNAME && host === WALLET_HOSTNAME && request.method === 'POST' &&
    (uri === '/svc/usage/events' || uri === '/svc/usage/error-reports');
  const servesWallet = (!!WALLET_HOSTNAME && host === WALLET_HOSTNAME) || preview;
  const publicPreview = servesWallet && isLinkPreview(request);
  if (!(uri === BRIDGE_PATH && walletHost) && !publicMetrics && !publicPreview) {
    const credential = await readBasicAuthCredential(preview);
    if (credential.state === 'unavailable') return unavailable();
    if (credential.state === 'missing' && (BASIC_AUTH_REQUIRED || preview)) return unavailable();
    if (credential.state === 'present') {
      const auth = request.headers.authorization;
      if (!(auth && auth.value === credential.value) && !remembered(request, credential.value)) {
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

  if (!uri.startsWith('/svc/')) {
    const lastSegment = uri.split('/').pop();
    const spa = !uri.startsWith('/assets/') && !lastSegment.includes('.');
    request.uri = prefix + (spa ? '/index.html' : uri);
  }
  return request;
}
