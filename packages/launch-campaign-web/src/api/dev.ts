// Local dev entry, served by @hono/vite-dev-server inside plain `vite` (see vite.config.ts):
// one process, one port, no proxy and no CORS. Wiring is the local flavor of the Lambda entry:
// SQLite (auto-migrated), AES-256-GCM crypto derived from BETTER_AUTH_SECRET, in-process
// background tasks. The context builds lazily on the first API request, so `vite` still boots
// with an unfilled .env; API calls then fail with the env validation error instead.

import { Hono } from "hono"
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
dev.all("*", async (c) => {
  const app = await getApp()
  return app.fetch(c.req.raw, c.env)
})

export default dev
