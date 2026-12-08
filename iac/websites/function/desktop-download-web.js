// Viewer-request function for the docs host and the download host. The docs host maps a page path
// to the bucket key of its prerendered HTML. The download host serves nothing of its own: each of
// its paths redirects to the same path on the tier's docs host, and its root to the download page.
function handler(event) {
  const request = event.request;
  const host = request.headers.host.value;
  const uri = request.uri;
  if (host.startsWith('download.')) {
    const docsHost = 'docs.' + host.slice('download.'.length);
    return redirect('https://' + docsHost + (uri === '/' ? '/docs/download' : uri));
  }
  if (uri === '/') return redirect('/docs');
  if (uri.endsWith('/')) {
    request.uri += 'index.html';
  } else if (!uri.slice(uri.lastIndexOf('/') + 1).includes('.')) {
    request.uri += '/index.html';
  }
  return request;
}

// 302, not 301: a browser keeps a 301 for good, and the download host may serve a site again.
function redirect(location) {
  return {
    statusCode: 302,
    statusDescription: 'Found',
    headers: { location: { value: location } },
  };
}
