import express from "express"
import cors from "cors"
import { existsSync, readFileSync } from "fs"
import { join, resolve } from "path"
import { fileURLToPath } from "url"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { DEFAULT_PROFILES_DIR, loadProfileFile, loadProfilesDir } from "./profiles.ts"

/**
 * Dev/sandbox profile server. In staging/prod the same documents are static objects behind
 * S3 + CloudFront (iac/modules/config-service) — clients cannot tell the difference, which is
 * what deletes the sandbox resolution branches. Every profile is re-validated on read: an
 * invalid document is a 500 with the violations, never a silently-served half-truth.
 */

export interface ConfigServiceOptions {
  profilesDir?: string
  /** Same escape hatch as address-registry's serve.ts; route path kept identical for the eventual conversion. */
  oxideSandboxManifestPath?: string
}

const PROFILE_FILE_RE = /^[a-z0-9][a-z0-9-]{0,63}\.json$/

export function createConfigServiceApp(options: ConfigServiceOptions = {}): express.Express {
  const profilesDir = resolve(options.profilesDir ?? DEFAULT_PROFILES_DIR)

  // Boot-time gate: throws (and the process refuses to start) if any document is invalid.
  const bootProfiles = loadProfilesDir(profilesDir)

  const app = express()
  app.use(cors())
  app.disable("x-powered-by")

  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "config-service", profiles: [...bootProfiles.keys()] })
  })

  app.get("/profiles/:file", (req, res) => {
    const file = req.params.file
    if (!PROFILE_FILE_RE.test(file)) {
      res.status(404).json({ ok: false, error: "no such profile" })
      return
    }
    const path = join(profilesDir, file)
    if (!existsSync(path)) {
      res.status(404).json({ ok: false, error: "no such profile" })
      return
    }
    // Re-read + re-validate per request so sandbox launchers can rewrite documents in place.
    try {
      const { raw } = loadProfileFile(path)
      res.type("application/json").set("Cache-Control", "no-cache").send(raw)
    } catch (e) {
      res.status(500).json({ ok: false, error: (e as Error).message })
    }
  })

  app.get("/oxide/sandbox.json", (req, res) => {
    const manifestPath = options.oxideSandboxManifestPath ?? process.env.OXIDE_SANDBOX_MANIFEST_PATH
    if (!manifestPath || !existsSync(manifestPath)) {
      res.status(404).json({ ok: false, error: `sandbox oxide manifest not found at ${manifestPath ?? "(unset)"}` })
      return
    }
    res.type("application/json").send(readFileSync(manifestPath, "utf8"))
  })

  app.use((_req, res) => {
    res.status(404).json({ ok: false, error: "not found" })
  })

  return app
}

function main() {
  const profilesDir = process.env.CONFIG_SERVICE_PROFILES_DIR || DEFAULT_PROFILES_DIR
  const app = createConfigServiceApp({ profilesDir })
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.configService
  app.listen(port, () => {
    console.log(`config-service serving ${profilesDir} at http://localhost:${port}`)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
