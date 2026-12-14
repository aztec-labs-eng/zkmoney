/**
 * Refuses a browser request that a page on another site sent, before any per-viewer budget charges
 * it. The limiters key on the viewer's address, and any page a visitor has open sends from that
 * address: without this, a page could spend its visitor's budgets with requests the visitor never
 * made. CORS cannot stop it, because a simple POST reaches the server with no preflight.
 *
 * A browser names the page in `Origin` on every POST that leaves it, cross-origin no-cors requests
 * included, and CloudFront forwards that header here. A request with no `Origin` did not come from
 * a page, such as the campaign's server-side calls, so it passes. Reads pass too.
 */

import type { RequestHandler } from "express"

/** The mobile app's wallet page: the iOS app's scheme handler, and Android's asset loader. */
const APP_PAGE_ORIGINS = new Set(["zkm-engine://app", "https://appassets.androidplatform.net"])

const ZONE = "zk.money"

/** Methods a browser sends for a read, which change no budget the check protects. */
const READS = new Set(["GET", "HEAD", "OPTIONS"])

/** Whether `origin` is a zk.money page: one served over https from zk.money or a subdomain, or the
 * mobile app's wallet page. */
function isAllowedOrigin(origin: string): boolean {
  if (APP_PAGE_ORIGINS.has(origin)) return true
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  // A browser sends the serialized origin, so anything else, such as a path, did not come from one.
  if (url.protocol !== "https:" || url.origin !== origin) return false
  return url.hostname === ZONE || url.hostname.endsWith(`.${ZONE}`)
}

export const refuseCrossSite: RequestHandler = (req, res, next) => {
  const origin = req.header("origin")
  if (origin === undefined || READS.has(req.method) || isAllowedOrigin(origin)) {
    next()
    return
  }
  res.status(403).json({ error: "cross-site request refused" })
}
