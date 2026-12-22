import type { ContractServiceConfig, SourceArtifactManifest } from "@obsidion/core/types"
import {
  ConfigProfileError,
  type ConfigProfileErrorCode,
  type FetchProfileOptions,
  fetchConfigProfile,
  isExpired,
  parseServedProfile,
  retiredRollupVersion,
  retiredRollupVersions,
  resolveVersion,
  type RetiredRollupVersion,
} from "./client.js"
import type { ConfigProfile, ConfigVersion } from "./schema.js"
import { toContractServiceConfig } from "./toContractServiceConfig.js"

export type WalletProfileErrorCode =
  | "MISSING_CONFIG"
  | "IDENTITY_MISMATCH"
  | "NETWORK_MISMATCH"
  | "UNSUPPORTED_VERSION"

export class WalletProfileError extends Error {
  constructor(readonly code: WalletProfileErrorCode, message: string) {
    super(message)
    this.name = "WalletProfileError"
  }
}

export class ProfileNetworkMismatchError extends WalletProfileError {
  constructor(readonly profileNetwork: string, readonly activeNetwork: string, profileId: string) {
    super(
      "NETWORK_MISMATCH",
      `profile "${profileId}" is for network "${profileNetwork}" but this build is on "${activeNetwork}"`,
    )
    this.name = "ProfileNetworkMismatchError"
  }
}

export interface ResolveWalletProfileInput {
  profileUrl: string | undefined
  expectedProfileId: string | undefined
  network: string
  expectedRollupVersion?: string
  bakedProfile?: unknown
  forceBakedProfile?: boolean
  fetchImpl?: typeof fetch
  now?: () => Date
  timeoutMs?: number
}

export interface WalletProfileBoot {
  profile: ConfigProfile
  versionId: string
  version: ConfigVersion
  snapshot: ContractServiceConfig
  nodeUrl: string
  sourceRollups: readonly WalletSourceRollup[]
  sourceRollupIssues: readonly WalletSourceRollupIssue[]
  bootedFromBakedProfile: boolean
  liveFailure?: { code: ConfigProfileErrorCode; message: string }
  bakedProfileExpired?: boolean
}

export interface WalletSourceRollup extends RetiredRollupVersion {
  contracts: ContractServiceConfig
  artifacts?: SourceArtifactManifest
}

export interface WalletSourceRollupIssue {
  profileUrl: string
  code: ConfigProfileErrorCode | WalletProfileErrorCode | "UNKNOWN"
  message: string
}

export interface WalletProfileExpectations {
  source: string
  expectedProfileId: string
  network: string
  expectedRollupVersion?: string
}

export type ResolvedWalletProfile = Omit<
  WalletProfileBoot,
  "bootedFromBakedProfile" | "liveFailure" | "bakedProfileExpired"
>

export function resolveWalletProfileDocument(
  profile: ConfigProfile,
  expect: WalletProfileExpectations,
): ResolvedWalletProfile {
  if (profile.profileId !== expect.expectedProfileId) {
    throw new WalletProfileError(
      "IDENTITY_MISMATCH",
      `${expect.source} identifies as "${profile.profileId}" but this build expects ` +
        `"${expect.expectedProfileId}"`,
    )
  }
  if (profile.network !== expect.network) {
    throw new ProfileNetworkMismatchError(profile.network, expect.network, profile.profileId)
  }

  if (
    expect.expectedRollupVersion &&
    profile.shared.rollupVersion !== expect.expectedRollupVersion
  ) {
    throw new WalletProfileError(
      "UNSUPPORTED_VERSION",
      `profile "${profile.profileId}" is scoped to rollup ${profile.shared.rollupVersion}; this ` +
        `build speaks ${expect.expectedRollupVersion}. An app update is required before this ` +
        "profile can be adopted.",
    )
  }

  const { versionId, version } = resolveVersion(profile)

  return {
    profile,
    versionId,
    version,
    snapshot: toContractServiceConfig(profile),
    nodeUrl: version.nodeUrl,
    sourceRollups: retiredRollupVersions(profile).map((source) => ({
      ...source,
      contracts: toContractServiceConfig(profile, source.versionId),
    })),
    sourceRollupIssues: [],
  }
}

interface PreviousGenerationOptions
  extends Pick<FetchProfileOptions, "fetchImpl" | "now" | "timeoutMs"> {
  network: string
  activeNodeUrl: string
}

const sourceRollupKey = (source: WalletSourceRollup) =>
  [
    source.nodeUrl,
    source.manifestUrl,
    ...source.pins.map((pin) => `${pin.portal.toLowerCase()}\n${pin.expectedGitSha ?? ""}`).sort(),
  ].join("\n")

function distinctSourceRollups(sources: readonly WalletSourceRollup[]): WalletSourceRollup[] {
  const found = new Map<string, WalletSourceRollup>()
  for (const source of sources) {
    const key = sourceRollupKey(source)
    if (!found.has(key)) found.set(key, source)
  }
  return [...found.values()]
}

async function resolvePreviousGenerations(
  profile: ConfigProfile,
  options: PreviousGenerationOptions,
): Promise<{
  sourceRollups: WalletSourceRollup[]
  issues: WalletSourceRollupIssue[]
}> {
  let profileUrl = profile.shared.previousGenerationProfile
  const seen = new Set<string>()
  const sourceRollups: WalletSourceRollup[] = []
  const issues: WalletSourceRollupIssue[] = []
  while (profileUrl && !seen.has(profileUrl)) {
    const currentUrl = profileUrl
    seen.add(currentUrl)
    if (seen.size > 64) {
      issues.push({
        profileUrl: currentUrl,
        code: "INVALID_PROFILE",
        message: "previous-generation history exceeds 64 profiles",
      })
      break
    }

    try {
      const sourceProfile = await fetchConfigProfile(currentUrl, options)
      if (sourceProfile.network !== options.network) {
        throw new ProfileNetworkMismatchError(
          sourceProfile.network,
          options.network,
          sourceProfile.profileId,
        )
      }
      const source = resolveVersion(sourceProfile)
      const retired = retiredRollupVersion(source.versionId, source.version, options.activeNodeUrl)
      if (retired) {
        sourceRollups.push({
          ...retired,
          contracts: toContractServiceConfig(sourceProfile, source.versionId),
          artifacts: {
            profileUrl: currentUrl,
            profileId: sourceProfile.profileId,
            versionId: source.versionId,
            expectedSha256: source.version.artifactManifestSha256,
          },
        })
      }

      profileUrl = sourceProfile.shared.previousGenerationProfile
    } catch (error) {
      issues.push(sourceRollupIssue(currentUrl, error))
      break
    }
  }
  return { sourceRollups: distinctSourceRollups(sourceRollups), issues }
}

function sourceRollupIssue(profileUrl: string, error: unknown): WalletSourceRollupIssue {
  const code =
    error instanceof ConfigProfileError || error instanceof WalletProfileError
      ? error.code
      : "UNKNOWN"
  const message = error instanceof Error ? error.message : String(error)
  return { profileUrl, code, message }
}

async function withPreviousGenerations(
  resolved: ResolvedWalletProfile,
  input: ResolveWalletProfileInput,
): Promise<ResolvedWalletProfile> {
  const referenced = await resolvePreviousGenerations(resolved.profile, {
    network: input.network,
    activeNodeUrl: resolved.nodeUrl,
    fetchImpl: input.fetchImpl,
    now: input.now,
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  })
  return {
    ...resolved,
    sourceRollups: distinctSourceRollups([...resolved.sourceRollups, ...referenced.sourceRollups]),
    sourceRollupIssues: referenced.issues,
  }
}

export async function resolveWalletProfile(
  input: ResolveWalletProfileInput,
): Promise<WalletProfileBoot> {
  const { profileUrl, expectedProfileId } = input
  if (!profileUrl) {
    throw new WalletProfileError(
      "MISSING_CONFIG",
      "a profile URL is required to boot in profile mode",
    )
  }
  if (!expectedProfileId) {
    throw new WalletProfileError(
      "MISSING_CONFIG",
      `an expected profile id is required whenever a profile URL is set (${profileUrl})`,
    )
  }

  const expectations: WalletProfileExpectations = {
    source: `profile at ${profileUrl}`,
    expectedProfileId,
    network: input.network,
    expectedRollupVersion: input.expectedRollupVersion,
  }

  const now = input.now ?? (() => new Date())
  if (input.forceBakedProfile) {
    if (input.bakedProfile === undefined) {
      throw new WalletProfileError(
        "MISSING_CONFIG",
        "the shipped configuration was requested but this build baked no profile",
      )
    }
    const baked = parseServedProfile(input.bakedProfile, { now, ignoreExpiry: true })
    const resolved = await withPreviousGenerations(
      resolveWalletProfileDocument(baked, { ...expectations, source: "the baked profile" }),
      input,
    )
    return {
      ...resolved,
      bootedFromBakedProfile: true,
      bakedProfileExpired: isExpired(baked, now()),
    }
  }

  let profile: ConfigProfile
  try {
    profile = await fetchConfigProfile(profileUrl, {
      fetchImpl: input.fetchImpl,
      now: input.now,
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    })
  } catch (e) {
    const unreachable = e instanceof ConfigProfileError && e.code === "UNREACHABLE"
    if (!unreachable || input.bakedProfile === undefined) throw e
    const liveFailure = { code: e.code, message: e.message }
    try {
      const baked = parseServedProfile(input.bakedProfile, { now: input.now })
      const resolved = await withPreviousGenerations(
        resolveWalletProfileDocument(baked, {
          ...expectations,
          source: "the baked profile",
        }),
        input,
      )
      return { ...resolved, bootedFromBakedProfile: true, liveFailure }
    } catch (snapshotError) {
      throw withLiveFailure(snapshotError, e)
    }
  }

  const resolved = await withPreviousGenerations(
    resolveWalletProfileDocument(profile, expectations),
    input,
  )
  return { ...resolved, bootedFromBakedProfile: false }
}

function withLiveFailure(snapshotError: unknown, live: ConfigProfileError): unknown {
  if (!(snapshotError instanceof Error)) return snapshotError
  Object.defineProperty(snapshotError, "message", {
    value: `${snapshotError.message} (live profile unreachable: ${live.message})`,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(snapshotError, "cause", { value: live, configurable: true, writable: true })
  return snapshotError
}
