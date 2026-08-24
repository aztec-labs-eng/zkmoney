// Viewer-request function for the web-wallet distribution: basic auth + preview-host routing +
// the SPA rewrite.
//
// Basic auth: the credential lives in the associated KeyValueStore (key "basic-auth", value
// "Basic <base64(user:pass)>"); the whole Authorization header is string-compared, so no decode
// runs here. An absent key disarms the gate (public launch) — same semantic as the app-side
// basicAuth.ts ("empty user disarms").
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

async function handler(event) {
  const request = event.request;

  let expected = '';
  try {
    expected = await kvs.get('basic-auth');
  } catch (e) {
    // Key absent -> gate off.
  }
  if (expected) {
    const auth = request.headers.authorization;
    if (!auth || auth.value !== expected) {
      return {
        statusCode: 401,
        statusDescription: 'Unauthorized',
        headers: {
          'www-authenticate': { value: 'Basic realm="zk.money wallet"' },
        },
      };
    }
  }

  let prefix = '';
  const host = request.headers.host && request.headers.host.value;
  if (host) {
    const label = host.split('.')[0];
    if (PREVIEW_LABEL.test(label)) {
      prefix = '/previews/' + label;
    } else if (label !== 'wallet' && !host.endsWith('.cloudfront.net')) {
      return { statusCode: 404, statusDescription: 'Not Found' };
    }
  }

  const uri = request.uri;
  if (!uri.startsWith('/svc/')) {
    const lastSegment = uri.split('/').pop();
    const spa = !uri.startsWith('/assets/') && !lastSegment.includes('.');
    request.uri = prefix + (spa ? '/index.html' : uri);
  }
  return request;
}
