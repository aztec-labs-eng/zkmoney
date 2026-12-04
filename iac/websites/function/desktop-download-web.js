// Viewer-request function for the download and docs hosts: maps a page path to the bucket key of
// its prerendered HTML. The docs host's root is the docs index.
function handler(event) {
  const request = event.request;
  const uri = request.uri;
  if (uri === '/' && request.headers.host.value.startsWith('docs.')) {
    request.uri = '/docs/index.html';
  } else if (uri.endsWith('/')) {
    request.uri += 'index.html';
  } else if (!uri.slice(uri.lastIndexOf('/') + 1).includes('.')) {
    request.uri += '/index.html';
  }
  return request;
}
