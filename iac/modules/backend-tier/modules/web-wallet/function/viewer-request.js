// Viewer-request function for the web-wallet distribution: basic auth + preview-host routing +
// the SPA rewrite. Terraform renders it with `templatefile`: `canonical_hostname` below is the
// tier's one wallet alias, or empty when no campaign origin is configured.
//
// Basic auth: the credential lives in the associated KeyValueStore (key "basic-auth", value
// "Basic <base64(user:pass)>"); the whole Authorization header is string-compared, so no decode
// runs here. A missing or unreadable key fails closed while BASIC_AUTH_REQUIRED is true. Intentional
// public launch is a two-step operation: apply BASIC_AUTH_REQUIRED=false while the existing key
// keeps the curtain armed, then delete the key. One exemption: /bridge.html on a host that serves a
// wallet — the canonical one, or a wallet-pr-<n> preview. It is the page the launch campaign frames
// to hand a key over, and a frame cannot answer a 401: the browser renders the challenge as an
// opaque document, so the campaign's postMessage is refused and the hand-off silently falls back
// to a second passkey prompt. A preview needs the exemption for the same reason the canonical host
// does, and admits no more: the page only accepts messages from the campaign origin its own build
// names. The bare CloudFront hostname and unknown aliases stay gated on that path.
//
// Preview hosts: a wallet-pr-<n>.<zone> host (reachable via the distribution's wildcard alias)
// serves the bucket's previews/wallet-pr-<n>/ prefix — every URI except /svc/* is prefixed, so
// the bundle's absolute /assets/ paths resolve inside the preview without a Vite base change.
// The canonical wallet.<zone> host (and the bare *.cloudfront.net domain) serves the bucket root;
// any other host the wildcard alias catches (a typo, a stray subdomain) 404s rather than mirror
// the wallet on an arbitrary origin.
//
// SPA rewrite: extension-less paths outside /svc/ and /assets/ rewrite to index.html. Paths
// that look like files must 404 when missing, never serve index.html — index.html where
// sqlite3.wasm was expected hangs the PXE boot (docs/deploy-runbook.md §3.1).
import cf from 'cloudfront';

const kvs = cf.kvs();

const PREVIEW_LABEL = /^wallet-pr-\d+$/;
const BRIDGE_PATH = '/bridge.html';
const CANONICAL_HOSTNAME = '${canonical_hostname}';
const BASIC_AUTH_REQUIRED = ${basic_auth_required};

function unavailable() {
  return { statusCode: 503, statusDescription: 'Service Unavailable' };
}

async function readBasicAuthCredential() {
  try {
    if (!(await kvs.exists('basic-auth'))) return { state: 'missing' };
    const value = await kvs.get('basic-auth');
    return value ? { state: 'present', value } : { state: 'unavailable' };
  } catch (e) {
    return { state: 'unavailable' };
  }
}

async function handler(event) {
  const request = event.request;
  const host = request.headers.host && request.headers.host.value;
  const label = host ? host.split('.')[0] : '';
  const uri = request.uri;

  // Empty canonical means no campaign is configured for the tier, so there is no hand-off to
  // exempt anywhere — previews included.
  const walletHost = !!CANONICAL_HOSTNAME && (host === CANONICAL_HOSTNAME || PREVIEW_LABEL.test(label));
  if (!(uri === BRIDGE_PATH && walletHost)) {
    const credential = await readBasicAuthCredential();
    if (credential.state === 'unavailable') return unavailable();
    if (credential.state === 'missing' && BASIC_AUTH_REQUIRED) return unavailable();
    if (credential.state === 'present') {
      const auth = request.headers.authorization;
      if (!auth || auth.value !== credential.value) {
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
    if (PREVIEW_LABEL.test(label)) {
      prefix = '/previews/' + label;
    } else if (label !== 'wallet' && !host.endsWith('.cloudfront.net')) {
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
