// Viewer-request function for an apex that serves the site from S3. Short links redirect to the
// wallet's pages, well-known documents answer here, a donation link's share page is written here,
// and every other request reaches the bucket. The browser carries a link's #fragment across the
// redirect; the fragment never reaches here.
const WALLET = '${wallet_origin}';
const APEX = '${apex_origin}';
const WELL_KNOWN = ${well_known};
const PAGES = { '/p': '/link', '/r': '/request', '/s': '/split', '/connect': '/connect' };
const PAY_PAGE = /^\/pay\/[A-Za-z0-9_-]+$/;
// S3 serves no folder index, so a page kept as a folder's index.html is served under its folder.
const FOLDER_PAGES = {
  '/welcome-back': '/welcome-back/index.html',
  '/welcome-back/': '/welcome-back/index.html',
  '/waitlist': '/waitlist/index.html',
  '/waitlist/': '/waitlist/index.html',
  '/mobile-app': '/mobile-app/index.html',
  '/mobile-app/': '/mobile-app/index.html',
  '/card': '/card/index.html',
  '/card/': '/card/index.html',
  '/beta': '/beta/index.html',
  '/beta/': '/beta/index.html',
};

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

// /d?to=<address>[&title=<title>][&terms=<url>][&amount=<dollars>]: the page X frames as a Player Card
// (the site's /xcard/donate/index.html: S3 serves no folder index), with a link to finish in the wallet. The card and the wallet check
// the link in full; these caps only bound what is templated.
const DONATION_FIELDS = ['to', 'title', 'terms', 'amount'];
// Link previewers read the share page's card tags; a person goes straight on to the wallet.
const PREVIEWER = /Twitterbot|facebookexternalhit|Slackbot|Discordbot|TelegramBot|WhatsApp|LinkedInBot|Embedly|bot\b|crawler|spider/i;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^\d{1,6}$/;
const MAX_TITLE = 64;
const MAX_TERMS = 300;
const ENTITIES = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };
// The share page's copy. A CloudFront function imports nothing, so it lives here.
const SHARE = {
  title: 'Donate with zk.money',
  description: 'Donate from your zk.money balance. Private by default.',
  open: 'Open in zk.money',
};

function attr(text) {
  return text.replace(/[&"<>]/g, function (char) {
    return ENTITIES[char];
  });
}

function decoded(querystring, name) {
  const field = (querystring || {})[name];
  if (!field) return '';
  try {
    return decodeURIComponent(field.value.replace(/\+/g, ' '));
  } catch (e) {
    return '';
  }
}

function donationQuery(querystring) {
  const fields = {};
  DONATION_FIELDS.forEach(function (name) {
    fields[name] = decoded(querystring, name);
  });
  if (!ADDRESS.test(fields.to) || fields.title.length > MAX_TITLE) return '';
  if (fields.terms.length > MAX_TERMS) fields.terms = '';
  if (!AMOUNT.test(fields.amount)) fields.amount = '';
  return DONATION_FIELDS.filter(function (name) {
    return fields[name];
  })
    .map(function (name) {
      return name + '=' + encodeURIComponent(fields[name]);
    })
    .join('&');
}

function meta(key, value) {
  const kind = key.indexOf('og:') === 0 ? 'property' : 'name';
  return '<meta ' + kind + '="' + key + '" content="' + attr(value) + '" />';
}

function donationPage(query) {
  const player = APEX + '/xcard/donate/index.html?' + query;
  const image = APEX + '/xcard/donate-poster.png';
  return [
    '<!doctype html>',
    '<html lang="en"><head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<meta name="robots" content="noindex" />',
    '<title>' + attr(SHARE.title) + '</title>',
    meta('description', SHARE.description),
    meta('og:type', 'website'),
    meta('og:site_name', 'zk.money'),
    meta('og:title', SHARE.title),
    meta('og:description', SHARE.description),
    meta('og:url', APEX + '/d?' + query),
    meta('og:image', image),
    meta('twitter:card', 'player'),
    meta('twitter:site', '@zk_money'),
    meta('twitter:title', SHARE.title),
    meta('twitter:description', SHARE.description),
    meta('twitter:image', image),
    meta('twitter:player', player),
    meta('twitter:player:width', '480'),
    meta('twitter:player:height', '480'),
    '<style>html,body{margin:0;min-height:100%;background:#070707;color:#fdfdfd;font-family:system-ui,sans-serif}main{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:24px;box-sizing:border-box}iframe{width:480px;height:480px;max-width:calc(100vw - 32px);max-height:calc(100vw - 32px);border:0;border-radius:20px}a{display:inline-flex;align-items:center;height:48px;padding:0 28px;border-radius:999px;background:#ffffff1a;border:1px solid #ffffff24;color:#fdfdfd;font-weight:700;font-size:16px;text-decoration:none}</style>',
    '</head><body><main>',
    '<iframe src="' + attr(player) + '" title="' + attr(SHARE.title) + '"></iframe>',
    '<a href="' + attr(WALLET + '/d?' + query) + '" target="_blank" rel="noopener noreferrer">' + attr(SHARE.open) + '</a>',
    '</main></body></html>',
  ].join('\n');
}

function handler(event) {
  const request = event.request;
  if (request.uri === '/d') {
    const query = donationQuery(request.querystring);
    if (!query) return { statusCode: 404, statusDescription: 'Not Found' };
    // The card lets only its own host and X frame it, so www sends the page to the apex.
    if ('https://' + ((request.headers || {}).host || {}).value !== APEX) {
      return {
        statusCode: 301,
        statusDescription: 'Moved Permanently',
        headers: { location: { value: APEX + '/d?' + query } },
      };
    }
    const agent = ((request.headers || {})['user-agent'] || {}).value;
    if (agent && !PREVIEWER.test(agent)) {
      return {
        statusCode: 302,
        statusDescription: 'Found',
        headers: { location: { value: WALLET + '/d?' + query } },
      };
    }
    return {
      statusCode: 200,
      headers: {
        'content-type': { value: 'text/html; charset=utf-8' },
        'cache-control': { value: 'public, max-age=300' },
      },
      body: request.method === 'HEAD' ? '' : donationPage(query),
    };
  }
  const document = WELL_KNOWN[request.uri];
  if (document) {
    return {
      statusCode: 200,
      headers: { 'content-type': { value: 'application/json' } },
      body: request.method === 'HEAD' ? '' : document,
    };
  }

  const folderPage = FOLDER_PAGES[request.uri];
  if (folderPage) {
    request.uri = folderPage;
    return request;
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
