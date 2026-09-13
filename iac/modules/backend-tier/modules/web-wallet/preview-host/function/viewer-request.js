// Preview-only wallet distribution: wallet-pr-<n>.<zone> serves previews/wallet-pr-<n>/, other hosts
// 404. Gate = KVS key "preview-basic-auth" compared against the whole Authorization header; missing or
// unreadable fails closed, no public mode. SPA rewrite for extension-less paths outside /svc/ and /assets/.
import cf from 'cloudfront';

const kvs = cf.kvs();

const PREVIEW_LABEL = /^wallet-pr-\d+$/;
const PREVIEW_KEY = 'preview-basic-auth';

async function readCredential() {
  try {
    if (!(await kvs.exists(PREVIEW_KEY))) return null;
    return (await kvs.get(PREVIEW_KEY)) || null;
  } catch (e) {
    return null;
  }
}

async function handler(event) {
  const request = event.request;
  const host = request.headers.host && request.headers.host.value;
  const label = host ? host.split('.')[0] : '';
  if (!PREVIEW_LABEL.test(label)) return { statusCode: 404, statusDescription: 'Not Found' };

  const credential = await readCredential();
  if (!credential) return { statusCode: 503, statusDescription: 'Service Unavailable' };
  const auth = request.headers.authorization;
  if (!auth || auth.value !== credential) {
    return {
      statusCode: 401,
      statusDescription: 'Unauthorized',
      headers: {
        'www-authenticate': { value: 'Basic realm="zk.money wallet"' },
      },
    };
  }

  const uri = request.uri;
  if (!uri.startsWith('/svc/')) {
    const lastSegment = uri.split('/').pop();
    const spa = !uri.startsWith('/assets/') && !lastSegment.includes('.');
    request.uri = '/previews/' + label + (spa ? '/index.html' : uri);
  }
  return request;
}
