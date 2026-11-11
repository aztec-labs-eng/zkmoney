import { readFileSync, readdirSync } from "fs"
import { basename, join, resolve } from "path"
import { fileURLToPath } from "url"
import {
  type ConfigProfile,
  type ConfigVersion,
  type FeaturesDocument,
  FeaturesDocumentError,
  fetchConfigProfile,
  parseFeaturesDocument,
  resolveFeatureRoles,
  resolveVersion,
} from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { loadOxideDeployment } from "@obsidion/core/oxide"

const PACKAGE_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
export const DEFAULT_FEATURES_DIR = join(PACKAGE_ROOT, "features")

export class FeaturesLoadError extends Error {
  constructor(readonly file: string, message: string) {
    super(`${file}: ${message}`)
    this.name = "FeaturesLoadError"
  }
}

export interface LoadedFeatures {
  document: FeaturesDocument
  path: string
  raw: string
}

/** Strict: every feature this build reads, and no other. The file is named `<profileId>.json`. */
export function loadFeaturesFile(path: string): LoadedFeatures {
  const abs = resolve(path)
  let raw: string
  let data: unknown
  try {
    raw = readFileSync(abs, "utf8")
    data = JSON.parse(raw)
  } catch (e) {
    throw new FeaturesLoadError(abs, `unreadable: ${(e as Error).message}`)
  }
  let document: FeaturesDocument
  try {
    document = parseFeaturesDocument(data)
  } catch (e) {
    if (e instanceof FeaturesDocumentError) throw new FeaturesLoadError(abs, e.message)
    throw e
  }
  if (basename(abs) !== `${document.profileId}.json`)
    throw new FeaturesLoadError(
      abs,
      `filename must equal "<profileId>.json" (${document.profileId}.json)`,
    )
  return { document, path: abs, raw }
}

export function loadFeaturesDir(dir: string): Map<string, LoadedFeatures> {
  const out = new Map<string, LoadedFeatures>()
  for (const file of readdirSync(resolve(dir))
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const loaded = loadFeaturesFile(join(dir, file))
    out.set(loaded.document.profileId, loaded)
  }
  return out
}

export interface ProfileTarget {
  version: ConfigVersion
  network: Network
}

/** The profile's current version: what the document builds on once published. */
export function profileTarget(
  document: FeaturesDocument,
  profile: ConfigProfile,
  source: string,
): ProfileTarget {
  if (profile.profileId !== document.profileId || profile.network !== document.network)
    throw new Error(
      `${source} is ${profile.profileId} on ${profile.network}, not ${document.profileId} on ` +
        document.network,
    )
  return { version: resolveVersion(profile).version, network: profile.network as Network }
}

export async function fetchProfileTarget(
  document: FeaturesDocument,
  profileUrl: string,
  fetchImpl?: typeof fetch,
): Promise<ProfileTarget> {
  return profileTarget(document, await fetchConfigProfile(profileUrl, { fetchImpl }), profileUrl)
}

/** Every bound Oxide role must resolve in the profile's pinned deployment; any failure refuses. */
export async function checkOxideRoles(
  document: FeaturesDocument,
  { version, network }: ProfileTarget,
  fetchImpl?: typeof fetch,
): Promise<string[]> {
  const { manifestUrl, portal, expectedGitSha } = version.oxide
  const { deployment } = await loadOxideDeployment({
    manifestUrl,
    portal,
    expectedGitSha,
    network,
    fetchImpl,
  })
  return resolveFeatureRoles(document.features, deployment).problems.map(
    (p) => `features.${p.feature}.oxide.${p.role}: ${p.code} (${p.detail})`,
  )
}
