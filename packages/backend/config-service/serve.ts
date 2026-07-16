// Local config-registry server: serves a publish target directory with the
// same URL layout as the CDN (`/v1/<env>.json`, `/v1/<env>/<seq>.json`) so the
// mobile app / dashboard can consume a locally-published doc in dev.
//
//   pnpm publish:entry -- --entry entries/staging.json --target ./out
//   CONFIG_REGISTRY_ROOT=./out pnpm serve

import express from "express"
import cors from "cors"
import { existsSync, readFileSync } from "fs"
import { join, normalize } from "path"

function serve() {
  const root = process.env.CONFIG_REGISTRY_ROOT || "./out"
  const app = express()
  app.use(cors())

  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "config-service" })
  })

  app.get(/^\/.+\.json$/, (req, res) => {
    const relative = normalize(req.path).replace(/^(\.\.[/\\])+/, "")
    const path = join(root, relative)
    if (!path.startsWith(normalize(root)) || !existsSync(path)) {
      res.status(404).json({ ok: false, error: `not found: ${req.path}` })
      return
    }
    res.type("application/json").send(readFileSync(path, "utf8"))
  })

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 8083
  app.listen(port, () => {
    console.log(`config-service serving ${root} at http://localhost:${port}`)
  })
}

serve()
