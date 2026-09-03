import express from "express"
import cors from "cors"
import { existsSync, readFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { SERVICE_PORTS } from "@obsidion/core/constants"
import { isSupportedVersion } from "@obsidion/config-client"
import { DEFAULT_PROFILES_DIR, loadProfileFile, loadProfilesDir } from "./profiles.ts"
import { isEntryTimestampSentinel } from "./oxideEntryPin.ts"

/**
 * Dev/sandbox server; staging/prod serve the same documents from S3 + CloudFront and clients cannot
 * tell the difference. Every profile is re-validated on read: an invalid document is a 500, never a
 * silently-served half-truth.
 */

export interface ConfigServiceOptions {
  profilesDir?: string
  oxideSandboxManifestPath?: string
  /** Retired-deployment manifest a second relayer finalizes against after a sandbox portal roll. */
  oxideSandboxHistoricManifestPath?: string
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
      res.status(404).json({
        ok: false,
        error: `sandbox oxide manifest not found at ${manifestPath ?? "(unset)"}`,
      })
      return
    }
    const raw = readFileSync(manifestPath, "utf8")
    // A profile that pins this manifest must still match it: a redeploy after profile generation
    // would otherwise serve a coherent-looking pair whose contracts belong to the old stack. The
    // launcher regenerates manifest and profile in one run, so their stamps agree; anything
    // published since is a mismatch. Checked here, where both sides are in hand; the sentinel and
    // any state this route cannot read skip the check — each side already fails loudly on its own
    // surface.
    const sandboxProfilePath = join(profilesDir, "sandbox.json")
    if (existsSync(sandboxProfilePath)) {
      try {
        const { profile } = loadProfileFile(sandboxProfilePath)
        const entry = profile.versions[profile.current]
        const oxide = entry && isSupportedVersion(entry) ? entry.oxide : undefined
        const recorded = oxide?.expectedEntryTimestamp
        if (
          oxide &&
          recorded &&
          !isEntryTimestampSentinel(recorded) &&
          oxide.stack !== undefined &&
          oxide.manifestUrl.endsWith("/oxide/sandbox.json")
        ) {
          const live = JSON.parse(raw)?.versions?.[oxide.stack]?.current?.timestamp
          if (typeof live === "string" && Date.parse(live) !== Date.parse(recorded)) {
            res.status(500).json({
              ok: false,
              error:
                `the sandbox profile pins the oxide entry published ${recorded} but the served ` +
                `manifest carries ${live} — regenerate the sandbox profile`,
            })
            return
          }
        }
      } catch {
        // An unreadable profile or manifest is its own loud failure on its own route.
      }
    }
    res.type("application/json").send(raw)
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
  const app = createConfigServiceApp({ profilesDir })
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : SERVICE_PORTS.configService
  app.listen(port, () => {
    console.log(`config-service serving ${profilesDir} at http://localhost:${port}`)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
