// Viewer-request function for zk.money and www.zk.money. Short links redirect to the wallet's pages
// and every other request to the wallet's root: nothing reaches the placeholder origin. The browser
// carries a link's #fragment across the redirect; the fragment never reaches here.
// Short-link rules mirror the staging apex in iac/modules/app-tier/modules/web-wallet/function/viewer-request.js.
const WALLET = 'https://wallet.zk.money';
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
  const read = request.method === 'GET' || request.method === 'HEAD';
  const page = read && (PAGES[request.uri] || (PAY_PAGE.test(request.uri) ? request.uri : ''));
  const location = page ? WALLET + page + query(utmParams(request.querystring)) : WALLET + '/';
  return {
    statusCode: 302,
    statusDescription: 'Found',
    headers: {
      location: { value: location },
      'cache-control': { value: 'no-store' },
    },
  };
}
