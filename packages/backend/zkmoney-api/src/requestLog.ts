/**
 * Per-request line. A 204 has to be as visible as a 4xx: the CDN, the /svc proxy Lambda and the
 * ALB all keep no access log, so an unlogged status is unobservable everywhere.
 */

import type { NextFunction, Request, Response } from "express"

/** Depth only — an x-forwarded-for entry is a client IP, and none of them belong in a log. */
export function xffHops(header: string | undefined): number {
  return (header ?? "").split(",").filter((entry) => entry.trim() !== "").length
}

// Mounted before express.json so a parse failure and an unmatched-path 404 are logged too — those
// answer with no handler of their own, which is how a stale proxy route stays silent.
export function requestLog(req: Request, res: Response, next: NextFunction) {
  // The ALB polls this every few seconds; logging it buries everything else.
  if (req.path === "/health") return next()
  const started = performance.now()
  res.on("finish", () => {
    console.log(
      JSON.stringify({
        at: "request",
        method: req.method,
        // originalUrl, not path: inside a mounted router path is always "/".
        url: req.originalUrl,
        status: res.statusCode,
        ms: Math.round(performance.now() - started),
        hops: xffHops(req.headers["x-forwarded-for"] as string | undefined),
        // What `trust proxy` actually resolved. hops+1 > trusted means the setting is short.
        trusted: req.ips.length,
      }),
    )
  })
  next()
}
