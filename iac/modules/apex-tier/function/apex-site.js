// Viewer-request function for an apex that serves the site from S3. Short links redirect to the
// wallet's pages, well-known documents answer here, and every other request reaches the bucket.
// The browser carries a link's #fragment across the redirect; the fragment never reaches here.
const WALLET = '${wallet_origin}';
const WELL_KNOWN = ${well_known};
const PAGES = { '/p': '/link', '/r': '/request', '/connect': '/connect' };
const PAY_PAGE = /^\/pay\/[A-Za-z0-9_-]+$/;

// utm_* tags ride the redirect so the wallet can attribute the visit; no other parameter does.
function query(parts) {
  return parts.length ? '?' + parts.join('&') : '';
}

function utmParams(querystring) {
  const parts = [];
  for (const name in querystring || {}) {
    if (name.startsWith('utm_')) parts.push(name + '=' + querystring[name].value);
  }
  return parts;
}

function handler(event) {
  const request = event.request;
  const document = WELL_KNOWN[request.uri];
  if (document) {
    return {
      statusCode: 200,
      headers: { 'content-type': { value: 'application/json' } },
      body: request.method === 'HEAD' ? '' : document,
    };
  }

  const page = PAGES[request.uri] || (PAY_PAGE.test(request.uri) ? request.uri : '');
  if (!page) return request;
  return {
    statusCode: 302,
    statusDescription: 'Found',
    headers: {
      location: { value: WALLET + page + query(utmParams(request.querystring)) },
      'cache-control': { value: 'no-store' },
    },
  };
}
