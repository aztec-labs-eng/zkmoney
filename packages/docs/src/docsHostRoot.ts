export function docsHostRootPath(hostname: string, pathname: string): string | null {
  return hostname.startsWith("docs.") && pathname === "/" ? "/docs" : null
}

export function rootRedirectPath(hostname: string): string {
  return hostname.startsWith("download.") ? "/docs/desktop" : "/docs"
}

if (typeof window !== "undefined") {
  const { hostname, pathname, search, hash } = window.location
  const path = docsHostRootPath(hostname, pathname)
  if (path) window.history.replaceState(window.history.state, "", `${path}${search}${hash}`)
}
