import { z } from "zod"
import {
  type ConfigProfile,
  type ConfigVersion,
  VERSION_ENTRY_SCHEMA_VERSION,
  formatProfileIssues,
  isConfigVersionId,
  isSupportedVersion,
  isVersionSchemaMarker,
  parseConfigProfile,
} from "./schema.js"
import { DocumentFetchError, fetchJsonDocument, withoutUnknownKeys } from "./wire.js"

export type ConfigProfileErrorCode =
  | "UNREACHABLE"
  | "HTTP_ERROR"
  | "NOT_FOUND"
  | "INVALID_PROFILE"
  | "INVALID_VERSION"
  | "EXPIRED"
  | "VERSION_NOT_FOUND"
  | "UNSUPPORTED_VERSION_SCHEMA"

export class ConfigProfileError extends Error {
  constructor(readonly code: ConfigProfileErrorCode, message: string) {
    super(message)
    this.name = "ConfigProfileError"
  }
}

export interface FetchProfileOptions {
  fetchImpl?: typeof fetch
  now?: () => Date
  timeoutMs?: number
}

export const DEFAULT_PROFILE_FETCH_TIMEOUT_MS = 15_000

function parseWireProfile(data: unknown): ConfigProfile {
  try {
    return parseConfigProfile(data)
  } catch (e) {
    if (!(e instanceof z.ZodError)) throw e
    const pruned = withoutUnknownKeys(data, e)
    if (pruned === undefined) throw e
    return parseConfigProfile(pruned)
  }
}

export function parseServedProfile(
  data: unknown,
  options: { now?: () => Date; ignoreExpiry?: boolean } = {},
): ConfigProfile {
  const now = options.now ?? (() => new Date())
  let profile: ConfigProfile
  try {
    profile = parseWireProfile(data)
  } catch (e) {
    if (e instanceof z.ZodError) {
      throw new ConfigProfileError(
        "INVALID_PROFILE",
        `schema violations:\n${formatProfileIssues(e)}`,
      )
    }
    throw e
  }
  if (!options.ignoreExpiry && isExpired(profile, now())) {
    throw new ConfigProfileError(
      "EXPIRED",
      `profile "${profile.profileId}" expired at ${profile.expiresAt}`,
    )
  }
  return profile
}

export function isExpired(profile: ConfigProfile, now: Date): boolean {
  return !!profile.expiresAt && Date.parse(profile.expiresAt) <= now.getTime()
}

export async function fetchConfigProfile(
  profileUrl: string,
  options: FetchProfileOptions = {},
): Promise<ConfigProfile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? (() => new Date())
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROFILE_FETCH_TIMEOUT_MS

  let data: unknown
  try {
    data = await fetchJsonDocument(profileUrl, "profile", { fetchImpl, timeoutMs })
  } catch (e) {
    if (!(e instanceof DocumentFetchError)) throw e
    throw new ConfigProfileError(e.code === "NOT_JSON" ? "INVALID_PROFILE" : e.code, e.message)
  }

  return parseServedProfile(data, { now })
}

export interface ResolvedVersion {
  versionId: string
  version: ConfigVersion
}

function assertVersionId(versionId: string): void {
  if (!isConfigVersionId(versionId)) {
    throw new ConfigProfileError(
      "INVALID_VERSION",
      `version override "${versionId}" must be x.y.z without leading zeros`,
    )
  }
}

export function resolveVersion(
  profile: ConfigProfile,
  versionIdOverride?: string,
): ResolvedVersion {
  if (versionIdOverride !== undefined) assertVersionId(versionIdOverride)
  const versionId = versionIdOverride ?? profile.current
  if (!Object.hasOwn(profile.versions, versionId)) {
    throw new ConfigProfileError(
      "VERSION_NOT_FOUND",
      `version "${versionId}" is not in profile "${profile.profileId}" (${Object.keys(
        profile.versions,
      ).join(", ")})`,
    )
  }
  const version = profile.versions[versionId]
  if (!isSupportedVersion(version)) {
    const marker = (version as { schemaVersion?: unknown } | null | undefined)?.schemaVersion
    if (isVersionSchemaMarker(marker) && marker !== VERSION_ENTRY_SCHEMA_VERSION) {
      throw new ConfigProfileError(
        "UNSUPPORTED_VERSION_SCHEMA",
        `version "${versionId}" of profile "${profile.profileId}" is entry schema ` +
          `"${marker}"; this build reads "${VERSION_ENTRY_SCHEMA_VERSION}" — an app update is ` +
          "required before it can be used",
      )
    }
    throw new ConfigProfileError(
      "INVALID_PROFILE",
      `version "${versionId}" of profile "${profile.profileId}" is not a valid entry of schema ` +
        `"${VERSION_ENTRY_SCHEMA_VERSION}"`,
    )
  }
  return { versionId, version }
}

export function retiredRollupNodes(profile: ConfigProfile): Map<string, string> {
  const nodes = new Map<string, string>()
  for (const [id, version] of Object.entries(profile.versions)) {
    if (id === profile.current || !isSupportedVersion(version)) continue
    for (const { portal } of [version.oxide, ...(version.assets ?? [])])
      nodes.set(portal.toLowerCase(), version.nodeUrl)
  }
  return nodes
}

export interface RetiredRollupVersion {
  versionId: string
  nodeUrl: string
  manifestUrl: string
  pins: { portal: string; expectedGitSha?: string }[]
}

export function retiredRollupVersion(
  versionId: string,
  version: ConfigVersion,
  activeNodeUrl: string,
): RetiredRollupVersion | undefined {
  if (version.nodeUrl === activeNodeUrl) return undefined
  const pins = new Map<string, RetiredRollupVersion["pins"][number]>()
  for (const { portal, expectedGitSha } of [version.oxide, ...(version.assets ?? [])]) {
    if (pins.has(portal.toLowerCase())) continue
    pins.set(portal.toLowerCase(), {
      portal,
      ...(expectedGitSha ? { expectedGitSha } : {}),
    })
  }
  return {
    versionId,
    nodeUrl: version.nodeUrl,
    manifestUrl: version.oxide.manifestUrl,
    pins: [...pins.values()],
  }
}

export function retiredRollupVersions(profile: ConfigProfile): RetiredRollupVersion[] {
  const { nodeUrl } = resolveVersion(profile).version
  return Object.entries(profile.versions).flatMap(([versionId, version]) => {
    if (versionId === profile.current || !isSupportedVersion(version)) return []
    const retired = retiredRollupVersion(versionId, version, nodeUrl)
    return retired ? [retired] : []
  })
}

export function pinnedProfileUrl(profileUrl: string, versionId?: string): string {
  if (versionId === undefined) return profileUrl
  assertVersionId(versionId)
  const url = new URL(profileUrl)
  if (!url.pathname.endsWith("/current.json")) return profileUrl
  url.pathname = url.pathname.replace(/current\.json$/, `${versionId}.json`)
  return url.toString()
}
