// The campaign lives on the wallet's origin under one path prefix: the page at `/launch`, its assets
// under `/launch/assets/`, its API at `/launch/api/*`. The edge (and the dev entry) strip the prefix
// before the API, so server routes stay `/api/*`. Shared by the client, the server and the scripts;
// keep this file dependency-free.

export const CAMPAIGN_BASE_PATH = "/launch"

/** A campaign path (`/api/auth/get-session`, `/og.png`) as the browser requests it. */
export function sitePath(path: string): string {
  return `${CAMPAIGN_BASE_PATH}${path}`
}

/** The campaign's absolute URL on `origin`, no trailing slash. */
export function siteUrl(origin: string): string {
  return `${origin.replace(/\/$/, "")}${CAMPAIGN_BASE_PATH}`
}

/** `path` with the prefix removed, or null when it is not a campaign path. */
export function stripSitePath(path: string): string | null {
  if (path === CAMPAIGN_BASE_PATH) return "/"
  return path.startsWith(`${CAMPAIGN_BASE_PATH}/`) ? path.slice(CAMPAIGN_BASE_PATH.length) : null
}
