import express from "express"
import cors from "cors"
import { existsSync, readFileSync } from "fs"
import { join, resolve } from "path"
import { fileURLToPath } from "url"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { DEFAULT_PROFILES_DIR, loadProfileFile, loadProfilesDir } from "./profiles.ts"
import { ENTRY_HASH_SENTINEL, oxideEntryHash } from "./oxideEntryHash.ts"

/**
 * Dev/sandbox server; staging/prod serve the same documents from S3 + CloudFront and clients cannot
 * tell the difference. Every profile is re-validated on read: an invalid document is a 500, never a
 * silently-served half-truth.
 */

export interface ConfigServiceOptions {
  profilesDir?: string
  /** Path to the generated sandbox oxide manifest, served verbatim at `/oxide/sandbox.json`. */
  oxideSandboxManifestPath?: string
}

const PROFILE_FILE_RE = /^[a-z0-9][a-z0-9-]{0,63}\.json$/

export function createConfigServiceApp(options: ConfigServiceOptions = {}): express.Express {
  const profilesDir = resolve(options.profilesDir ?? DEFAULT_PROFILES_DIR)

  // Boot-time gate: any invalid document refuses startup.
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
    const raw = readFileSync(manifestPath, "utf8")
    // A profile that fingerprints this manifest must still describe it: an oxide redeploy after
    // profile generation would otherwise serve a coherent-looking pair whose contracts belong to
    // the old stack. Checked here, where both sides are in hand; the sentinel and any state this
    // route cannot read skip the check — each side already fails loudly on its own surface.
    const sandboxProfilePath = join(profilesDir, "sandbox.json")
    if (existsSync(sandboxProfilePath)) {
      try {
        const { profile } = loadProfileFile(sandboxProfilePath)
        const oxide = profile.versions[profile.current]?.oxide
        const recorded = oxide?.expectedEntryHash
        if (
          oxide &&
          recorded &&
          recorded.toLowerCase() !== ENTRY_HASH_SENTINEL &&
          oxide.manifestUrl.endsWith("/oxide/sandbox.json")
        ) {
          const current = JSON.parse(raw)?.versions?.[oxide.stack]?.current
          if (current && typeof current === "object") {
            const live = oxideEntryHash(current as Record<string, unknown>)
            if (live.toLowerCase() !== recorded.toLowerCase()) {
              res.status(500).json({
                ok: false,
                error:
                  `the sandbox profile fingerprints oxide entry ${recorded} but the served ` +
                  `manifest hashes to ${live} — regenerate the sandbox profile`,
              })
              return
            }
          }
        }
      } catch {
        // An unreadable profile or manifest is its own loud failure on its own route.
      }
    }
    res.type("application/json").send(raw)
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
