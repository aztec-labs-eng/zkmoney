// Viewer-request function for the zk.money apex: the site's distribution. Short links redirect to
// the wallet's pages, and every other request passes to the site untouched. The browser carries a
// link's #fragment across the redirect; the fragment never reaches here.
// Mirrors the staging apex in iac/modules/app-tier/modules/web-wallet/function/viewer-request.js.
const WALLET = 'https://wallet.zk.money';
const PAGES = { '/p': '/link', '/r': '/request', '/connect': '/connect' };
const PAY_PAGE = /^\/pay\/[A-Za-z0-9_-]+$/;

function handler(event) {
  const request = event.request;
  const read = request.method === 'GET' || request.method === 'HEAD';
  const page = PAGES[request.uri] || (PAY_PAGE.test(request.uri) ? request.uri : '');
  if (!read || !page) return request;
  return {
    statusCode: 302,
    statusDescription: 'Found',
    headers: {
      location: { value: WALLET + page },
      'cache-control': { value: 'no-store' },
    },
  };
}
