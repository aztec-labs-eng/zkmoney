// The password gate of the flow docs. The key-value store's "basic-auth" holds the Authorization
// header to expect. Without it the site answers 503, so a site with no password serves nothing.
import cf from 'cloudfront';

const kvs = cf.kvs();

async function handler(event) {
  let expected;
  try {
    expected = await kvs.get('basic-auth');
  } catch (e) {
    expected = undefined;
  }
  if (!expected) return { statusCode: 503, statusDescription: 'Service Unavailable' };
  const auth = event.request.headers.authorization;
  if (auth && auth.value === expected) return event.request;
  return {
    statusCode: 401,
    statusDescription: 'Unauthorized',
    headers: { 'www-authenticate': { value: 'Basic realm="zk.money flows"' } },
  };
}
