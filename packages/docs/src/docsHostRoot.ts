/**
 * On a docs host the CDN answers `/` with the docs index (iac/websites/function), but the router
 * renders whatever the address bar names, and `/` holds only a redirect. So the address bar is
 * pointed at the docs index before the app hydrates, and the router and the served page agree.
 */
export function docsHostRootPath(hostname: string, pathname: string): string | null {
  return hostname.startsWith("docs.") && pathname === "/" ? "/docs" : null
}

/**
 * Where `/` leads on every other host, which the CDN answers with the redirect page
 * (src/pages/index.tsx): the download page on a download host, the docs index elsewhere.
 */
export function rootRedirectPath(hostname: string): string {
  return hostname.startsWith("download.") ? "/docs/download" : "/docs"
}

if (typeof window !== "undefined") {
  const { hostname, pathname, search, hash } = window.location
  const path = docsHostRootPath(hostname, pathname)
  if (path) window.history.replaceState(window.history.state, "", `${path}${search}${hash}`)
}
