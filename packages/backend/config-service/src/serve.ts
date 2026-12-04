import express from "express"
import cors from "cors"
import { existsSync, readFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { FEATURES_DOCUMENT_SCHEMA_VERSION } from "@obsidion/config-client"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { DEFAULT_FEATURES_DIR, loadFeaturesDir, loadFeaturesFile } from "./features.ts"
import { DEFAULT_PROFILES_DIR, loadProfileFile, loadProfilesDir } from "./profiles.ts"

/**
 * Dev/sandbox server; staging/prod serve the same documents from S3 + CloudFront and clients cannot
 * tell the difference. Every profile is re-validated on read: an invalid document is a 500, never a
 * silently-served half-truth.
 */

export interface ConfigServiceOptions {
  profilesDir?: string
  featuresDir?: string
  oxideSandboxManifestPath?: string
  /** Retired-deployment manifest a second relayer finalizes against after a sandbox portal roll. */
  oxideSandboxHistoricManifestPath?: string
}

const PROFILE_FILE_RE = /^[a-z0-9][a-z0-9-]{0,63}\.json$/

export function createConfigServiceApp(options: ConfigServiceOptions = {}): express.Express {
  const profilesDir = resolve(options.profilesDir ?? DEFAULT_PROFILES_DIR)

  // Boot-time gate: any invalid document refuses startup.
  const bootProfiles = loadProfilesDir(profilesDir, { requireCanonicalFilename: false })
  const featuresDir = resolve(options.featuresDir ?? DEFAULT_FEATURES_DIR)
  if (existsSync(featuresDir)) loadFeaturesDir(featuresDir)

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
      const { raw } = loadProfileFile(path, { requireCanonicalFilename: false })
      res.type("application/json").set("Cache-Control", "no-cache").send(raw)
    } catch (e) {
      res.status(500).json({ ok: false, error: (e as Error).message })
    }
  })

  // A served profile with no features document gets an empty one, so a sandbox boots quietly.
  app.get("/features/:file", (req, res) => {
    const file = req.params.file
    if (!PROFILE_FILE_RE.test(file)) {
      res.status(404).json({ ok: false, error: "no such features document" })
      return
    }
    try {
      const path = join(featuresDir, file)
      if (existsSync(path)) {
        res
          .type("application/json")
          .set("Cache-Control", "no-cache")
          .send(loadFeaturesFile(path).raw)
        return
      }
      const profilePath = join(profilesDir, file)
      if (!existsSync(profilePath)) {
        res.status(404).json({ ok: false, error: "no such features document" })
        return
      }
      const { profile } = loadProfileFile(profilePath, { requireCanonicalFilename: false })
      res.set("Cache-Control", "no-cache").json({
        schemaVersion: FEATURES_DOCUMENT_SCHEMA_VERSION,
        profileId: profile.profileId,
        network: profile.network,
        features: {},
      })
    } catch (e) {
      res.status(500).json({ ok: false, error: (e as Error).message })
    }
  })

  app.get("/oxide/sandbox.json", (_req, res) => {
    const manifestPath = options.oxideSandboxManifestPath ?? process.env.OXIDE_SANDBOX_MANIFEST_PATH
    if (!manifestPath || !existsSync(manifestPath)) {
      res.status(404).json({
        ok: false,
        error: `sandbox oxide manifest not found at ${manifestPath ?? "(unset)"}`,
      })
      return
    }
    res.type("application/json").send(readFileSync(manifestPath, "utf8"))
  })

  app.get("/oxide/sandbox.historic.json", (_req, res) => {
    // Defaults to the live manifest's sibling: rollSandboxPortal.ts writes both into one directory.
    const livePath = options.oxideSandboxManifestPath ?? process.env.OXIDE_SANDBOX_MANIFEST_PATH
    const historicPath =
      options.oxideSandboxHistoricManifestPath ??
      process.env.OXIDE_SANDBOX_HISTORIC_MANIFEST_PATH ??
      (livePath ? join(dirname(livePath), "sandbox.historic.json") : undefined)
    if (!historicPath || !existsSync(historicPath)) {
      res.status(404).json({
        ok: false,
        error: `sandbox historic oxide manifest not found at ${historicPath ?? "(unset)"}`,
      })
      return
    }
    res.type("application/json").send(readFileSync(historicPath, "utf8"))
  })

  app.use((_req, res) => {
    res.status(404).json({ ok: false, error: "not found" })
  })

  return app
}

function main() {
  const profilesDir = process.env.CONFIG_SERVICE_PROFILES_DIR || DEFAULT_PROFILES_DIR
  const featuresDir = process.env.CONFIG_SERVICE_FEATURES_DIR || DEFAULT_FEATURES_DIR
  const app = createConfigServiceApp({ profilesDir, featuresDir })
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.configService
  app.listen(port, () => {
    console.log(`config-service serving ${profilesDir} at http://localhost:${port}`)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
