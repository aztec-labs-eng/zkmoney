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

  app.get("/oxide/sandbox.json", (_req, res) => {
    const manifestPath = options.oxideSandboxManifestPath ?? process.env.OXIDE_SANDBOX_MANIFEST_PATH
    if (!manifestPath || !existsSync(manifestPath)) {
      res.status(404).json({
        ok: false,
        error: `sandbox oxide manifest not found at ${manifestPath ?? "(unset)"}`,
      })
      return
    }
    const raw = readFileSync(manifestPath, "utf8")
    const drift = pinnedEntryDrift(profilesDir, "/oxide/sandbox.json", (oxide) =>
      oxide.stack === undefined
        ? undefined
        : { pin: oxide.stack, live: JSON.parse(raw)?.versions?.[oxide.stack]?.current?.timestamp },
    )
    if (drift) {
      res.status(500).json({ ok: false, error: drift })
      return
    }
    res.type("application/json").send(raw)
  })

  app.get("/oxide/sandbox.v4.json", (_req, res) => {
    const livePath = options.oxideSandboxManifestPath ?? process.env.OXIDE_SANDBOX_MANIFEST_PATH
    const v4Path = livePath ? livePath.replace(/\.json$/, ".v4.json") : undefined
    if (!v4Path || !existsSync(v4Path)) {
      res.status(404).json({
        ok: false,
        error: `sandbox oxide v4 manifest not found at ${v4Path ?? "(unset)"}`,
      })
      return
    }
    const raw = readFileSync(v4Path, "utf8")
    let deployments: { portal?: unknown; updatedAt?: unknown }[]
    try {
      deployments = JSON.parse(raw)?.deployments ?? []
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: `sandbox oxide v4 manifest is not JSON: ${(error as Error).message}`,
      })
      return
    }
    const drift = pinnedEntryDrift(profilesDir, "/oxide/sandbox.v4.json", (oxide) => {
      if (!oxide.portal) return undefined
      const pinned = oxide.portal.toLowerCase()
      const live = deployments.find(
        (d) => typeof d.portal === "string" && d.portal.toLowerCase() === pinned,
      )?.updatedAt
      return { pin: `deployment ${oxide.portal}`, live }
    })
    if (drift) {
      res.status(500).json({ ok: false, error: drift })
      return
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

/**
 * The served manifest must still be the one the sandbox profile pinned: a redeploy after profile
 * generation leaves a pair that describes two stacks. The launcher regenerates both in one run.
 */
function pinnedEntryDrift(
  profilesDir: string,
  urlSuffix: string,
  liveStamp: (oxide: {
    stack?: string
    portal?: string
  }) => { pin: string; live: unknown } | undefined,
): string | undefined {
  const sandboxProfilePath = join(profilesDir, "sandbox.json")
  if (!existsSync(sandboxProfilePath)) return undefined
  try {
    const { profile } = loadProfileFile(sandboxProfilePath)
    const entry = profile.versions[profile.current]
    const oxide = entry && isSupportedVersion(entry) ? entry.oxide : undefined
    const recorded = oxide?.expectedEntryTimestamp
    if (!oxide || !recorded || isEntryTimestampSentinel(recorded)) return undefined
    if (!oxide.manifestUrl.endsWith(urlSuffix)) return undefined
    const stamp = liveStamp(oxide)
    if (
      stamp &&
      typeof stamp.live === "string" &&
      Date.parse(stamp.live) !== Date.parse(recorded)
    ) {
      return (
        `the sandbox profile pins ${stamp.pin} published ${recorded} but the served manifest ` +
        `carries ${stamp.live} — regenerate the sandbox profile`
      )
    }
  } catch {
    // An unreadable profile or manifest is its own loud failure on its own route.
  }
  return undefined
}
