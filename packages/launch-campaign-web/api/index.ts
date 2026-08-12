// Vercel serverless entry for every /api/* route; the vercel.json rewrite
// (/api/:apiPath* -> /api/index) funnels nested paths here because the api/
// filesystem router only matches single segments. Bundled straight from
// source by @vercel/node during `vercel build` (no Nitro build step, which
// matters: the function builds run before the framework build command).
import type { IncomingMessage, ServerResponse } from "node:http"
import { toNodeListener } from "h3"
import { getApp } from "../server/app"

type Listener = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>

let listenerPromise: Promise<Listener> | undefined

// Vercel invokes the function with the original request URL untouched; the
// rewrite only selects which function runs. Guard anyway: if an invocation
// ever arrives with the rewrite destination as req.url, rebuild the original
// pathname + query from the apiPath match (query param or the
// x-now-route-matches header) so h3 and Better Auth always see the real URL.
export function restoreOriginalUrl(req: Pick<IncomingMessage, "url" | "headers">): void {
  if (!req.url) return
  const url = new URL(req.url, "http://internal")
  if (url.pathname !== "/api/index" && url.pathname !== "/api/index.ts") return
  let apiPath = url.searchParams.get("apiPath")
  if (apiPath === null) {
    const matches = req.headers["x-now-route-matches"]
    if (typeof matches === "string") {
      const parsed = new URLSearchParams(matches)
      apiPath = parsed.get("apiPath") ?? parsed.get("1")
    }
  }
  if (apiPath === null) return
  url.searchParams.delete("apiPath")
  url.pathname = apiPath ? `/api/${apiPath}` : "/api"
  req.url = url.pathname + url.search
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    restoreOriginalUrl(req)
    const listener = await (listenerPromise ??= getApp().then(toNodeListener))
    await listener(req, res)
  } catch (error) {
    console.error("launch-campaign API error:", error)
    if (!res.headersSent) {
      res.statusCode = 500
      res.setHeader("content-type", "application/json")
    }
    res.end(JSON.stringify({ error: "Internal Server Error" }))
  }
}
