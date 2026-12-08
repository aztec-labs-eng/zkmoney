/**
 * On a docs host the CDN answers `/` with the docs index (iac/websites/function), but the router
 * renders whatever the address bar names, and `/` is the download page. So the address bar is
 * pointed at the docs index before the app hydrates, and the router and the served page agree.
 */
export function docsHostRootPath(hostname: string, pathname: string): string | null {
  return hostname.startsWith("docs.") && pathname === "/" ? "/docs" : null
}

if (typeof window !== "undefined") {
  const { hostname, pathname, search, hash } = window.location
  const path = docsHostRootPath(hostname, pathname)
  if (path) window.history.replaceState(window.history.state, "", `${path}${search}${hash}`)
}
