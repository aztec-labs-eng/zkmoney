// Viewer-request function for an apex that serves the site from S3. Short links redirect to the
// wallet's pages, asset links answer here, and every other request reaches the bucket. The browser
// carries a link's #fragment across the redirect; the fragment never reaches here.
const WALLET = '${wallet_origin}';
const ASSET_LINKS = ${asset_links};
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
  if (ASSET_LINKS && request.uri === '/.well-known/assetlinks.json') {
    return {
      statusCode: 200,
      headers: { 'content-type': { value: 'application/json' } },
      body: request.method === 'HEAD' ? '' : ASSET_LINKS,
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
