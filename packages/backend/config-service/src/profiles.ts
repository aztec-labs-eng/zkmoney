import { readFileSync, readdirSync } from "fs"
import { basename, join, resolve } from "path"
import { fileURLToPath } from "url"
import { z } from "zod"
import { type ConfigProfile, formatProfileIssues, parseConfigProfile } from "@obsidion/config-client"
import { claimFpcPolicyIssues } from "./claimFpcPolicy.ts"

const PACKAGE_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..")
export const DEFAULT_PROFILES_DIR = join(PACKAGE_ROOT, "profiles")

export class ProfileLoadError extends Error {
  constructor(
    readonly file: string,
    message: string,
  ) {
    super(`${file}: ${message}`)
    this.name = "ProfileLoadError"
  }
}

export interface LoadedProfile {
  profile: ConfigProfile
  path: string
  raw: string
}

export interface LoadProfileOptions {
  requireCanonicalFilename?: boolean
}

export function loadProfileFile(path: string, options: LoadProfileOptions = {}): LoadedProfile {
  const abs = resolve(path)
  let raw: string
  try {
    raw = readFileSync(abs, "utf8")
  } catch (e) {
    throw new ProfileLoadError(abs, `unreadable: ${(e as Error).message}`)
  }
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (e) {
    throw new ProfileLoadError(abs, `invalid JSON: ${(e as Error).message}`)
  }
  let profile: ConfigProfile
  try {
    profile = parseConfigProfile(data)
  } catch (e) {
    if (e instanceof z.ZodError) throw new ProfileLoadError(abs, `schema violations:\n${formatProfileIssues(e)}`)
    throw e
  }
  // The profile schema treats `meta` as opaque; every sponsored flow reads ClaimFPC's.
  const policyIssues = claimFpcPolicyIssues(profile)
  if (policyIssues.length > 0) {
    throw new ProfileLoadError(
      abs,
      `ClaimFPC policy the wallet cannot read:\n${policyIssues.join("\n")}`,
    )
  }
  if (options.requireCanonicalFilename !== false) {
    const expected = `${profile.profileId}.json`
    if (basename(abs) !== expected) {
      throw new ProfileLoadError(abs, `filename must equal "<profileId>.json" (${expected})`)
    }
  }
  return { profile, path: abs, raw }
}

/** Throws on the first invalid document — fail loudly, never serve a partial set. */
export function loadProfilesDir(
  dir: string,
  options: LoadProfileOptions = {},
): Map<string, LoadedProfile> {
  const absDir = resolve(dir)
  let entries: string[]
  try {
    entries = readdirSync(absDir).filter((f) => f.endsWith(".json"))
  } catch (e) {
    throw new ProfileLoadError(absDir, `unreadable directory: ${(e as Error).message}`)
  }
  const out = new Map<string, LoadedProfile>()
  for (const file of entries.sort()) {
    const loaded = loadProfileFile(join(absDir, file), options)
    out.set(loaded.profile.profileId, loaded)
  }
  return out
}
