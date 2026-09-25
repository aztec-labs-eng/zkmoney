// Local dev entry, served by @hono/vite-dev-server inside plain `vite` (see vite.config.ts):
// one process, one port, no proxy and no CORS. Wiring is the local flavor of the Lambda entry:
// SQLite (auto-migrated), AES-256-GCM crypto derived from BETTER_AUTH_SECRET, in-process
// background tasks. The context builds lazily on the first API request, so `vite` still boots
// with an unfilled .env; API calls then fail with the env validation error instead.
//
// Requests arrive under the campaign's path prefix, as they do at the deployed edge; the prefix is
// stripped here, so the app serves `/api/*` and `/invite/*` in both places.

import { Hono } from "hono"
import { CAMPAIGN_BASE_PATH, stripSitePath } from "../../lib/sitePath"
import { createApiApp } from "./app"
import { createServerContext } from "./auth"
import { createLocalCrypto } from "./crypto"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {
    // optional
  }
}

let appPromise: Promise<Hono> | undefined

function getApp(): Promise<Hono> {
  return (appPromise ??= createServerContext({
    crypto: (env) => createLocalCrypto(env.authSecret),
  }).then(({ auth, db, campaign }) => createApiApp(auth, db, campaign)))
}

const dev = new Hono()
dev.all(`${CAMPAIGN_BASE_PATH}/*`, async (c) => {
  const app = await getApp()
  const url = new URL(c.req.url)
  url.pathname = stripSitePath(url.pathname) ?? url.pathname
  return app.fetch(new Request(url, c.req.raw), c.env)
})

export default dev
