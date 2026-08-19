// Viewer-request function for the web-wallet distribution: basic auth + the SPA rewrite.
//
// Basic auth: the credential lives in the associated KeyValueStore (key "basic-auth", value
// "Basic <base64(user:pass)>"); the whole Authorization header is string-compared, so no decode
// runs here. An absent key disarms the gate (public launch) — same semantic as the app-side
// basicAuth.ts ("empty user disarms").
//
// SPA rewrite: extension-less paths outside /svc/ and /assets/ rewrite to /index.html. Paths
// that look like files must 404 when missing, never serve index.html — index.html where
// sqlite3.wasm was expected hangs the PXE boot (docs/deploy-runbook.md §3.1).
import cf from 'cloudfront';

const kvs = cf.kvs();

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

  const uri = request.uri;
  const lastSegment = uri.split('/').pop();
  if (!uri.startsWith('/svc/') && !uri.startsWith('/assets/') && !lastSegment.includes('.')) {
    request.uri = '/index.html';
  }
  return request;
}
