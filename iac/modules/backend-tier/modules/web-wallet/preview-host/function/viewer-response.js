// Per-host response headers (a response-headers policy binds to a path, and both apps arrive as "/"):
// wallet hosts get the canonical wallet's set, /bridge.html frameable by the preview zone; campaign hosts none.
const WALLET_LABEL = /^wallet-pr-\d+$/;
const BRIDGE_FRAME_ANCESTORS = 'frame-ancestors https://*.${host_zone}';

function handler(event) {
  const request = event.request;
  const response = event.response;
  const host = request.headers.host && request.headers.host.value.toLowerCase();
  const label = host ? host.split('.')[0] : '';
  if (!WALLET_LABEL.test(label)) return response;

  const headers = response.headers;
  headers['cross-origin-opener-policy'] = { value: 'same-origin' };
  headers['cross-origin-embedder-policy'] = { value: 'require-corp' };
  headers['permissions-policy'] = { value: 'camera=(self), microphone=(), geolocation=(), payment=()' };
  headers['x-content-type-options'] = { value: 'nosniff' };
  headers['referrer-policy'] = { value: 'no-referrer' };
  if (request.uri === '/previews/' + label + '/bridge.html') {
    headers['content-security-policy'] = { value: BRIDGE_FRAME_ANCESTORS };
    delete headers['x-frame-options'];
  } else {
    headers['x-frame-options'] = { value: 'DENY' };
  }
  return response;
}
