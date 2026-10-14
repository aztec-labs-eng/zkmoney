import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { SchnorrInitializerlessAccountContractArtifact } from "@aztec-labs/accounts/schnorr"
import {
  contractArtifactToBuffer,
  loadContractArtifact,
  type ContractArtifact,
} from "@aztec-labs/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import {
  isL2ContractEntry,
  isSupportedVersion,
  parseArtifactManifest,
  parseConfigProfile,
  type ArtifactManifest,
  type ConfigProfile,
  type ConfigVersion,
} from "@obsidion/config-client"

const SHA256 = /^[0-9a-f]{64}$/
const CLASS_ID = /^0x[0-9a-f]{64}$/

const digest = (body: string) => createHash("sha256").update(body).digest("hex")
const render = (value: unknown) => JSON.stringify(value, null, 2) + "\n"

export interface CompiledArtifactSource {
  path: string
  body: string
  value: unknown
  encoding?: "aztec-contract-artifact"
}

export function adminAccountArtifactSource(): CompiledArtifactSource {
  return {
    path: "@aztec-labs/accounts/schnorr",
    body: contractArtifactToBuffer(SchnorrInitializerlessAccountContractArtifact).toString("utf8"),
    value: SchnorrInitializerlessAccountContractArtifact,
    encoding: "aztec-contract-artifact",
  }
}

/** The promoted base whose closure this release carries forward; absent only for a generation with no history. */
export interface ArtifactHistory {
  profile: ConfigProfile
  manifestBody: string
}

export interface PrepareArtifactReleaseInput {
  profile: ConfigProfile
  previous?: ArtifactHistory
  compiledArtifacts: CompiledArtifactSource[]
}

export interface SkippedArtifact {
  name: string
  classId: string
  sourcePath: string
}

export interface PreparedArtifactRelease {
  profile: ConfigProfile
  versionId: string
  manifest: ArtifactManifest
  manifestBody: string
  manifestSha256: string
  blobs: Array<{ body: string; sha256: string; sourcePath: string }>
  /** Compiled classes left out: not required by the profile and not a successor of a historical name. */
  skipped: SkippedArtifact[]
}

type ClassIdForArtifact = (artifact: unknown) => Promise<string>

function selectedVersion(profile: ConfigProfile, label: string) {
  const ids = Object.keys(profile.versions)
  if (ids.length !== 1 || ids[0] !== profile.current) {
    throw new Error(`${label} must contain only its selected version`)
  }
  const entry = profile.versions[profile.current]!
  if (!isSupportedVersion(entry)) {
    throw new Error(`${label} version ${profile.current} uses an unsupported entry schema`)
  }
  return { versionId: profile.current, entry }
}

function requiredClassIds(entry: ConfigVersion): Set<string> {
  const ids = new Set<string>()
  for (const contract of Object.values(entry.contracts)) {
    if (isL2ContractEntry(contract)) ids.add(contract.classId.toLowerCase())
  }
  return ids
}

/** The previous closure, checksums only: clients derive each blob's URL from the profile URL. */
function carriedClasses(
  profile: ConfigProfile,
  previous: ArtifactHistory,
): ArtifactManifest["classes"] {
  const { versionId: previousVersionId, entry: previousEntry } = selectedVersion(
    previous.profile,
    "previous profile",
  )
  if (profile.profileId !== previous.profile.profileId) {
    throw new Error(
      `profile ${profile.profileId} cannot carry history from ${previous.profile.profileId}`,
    )
  }
  if (!previousEntry.artifactManifestSha256) {
    throw new Error(
      `previous profile ${previousVersionId} has no artifact manifest pin; bootstrap it before deploying another version`,
    )
  }
  const previousSha256 = digest(previous.manifestBody)
  if (previousEntry.artifactManifestSha256 !== previousSha256) {
    throw new Error(
      `previous profile pins artifact manifest ${previousEntry.artifactManifestSha256}, got ${previousSha256}`,
    )
  }
  const manifest = parseArtifactManifest(JSON.parse(previous.manifestBody))
  if (manifest.profileId !== profile.profileId || manifest.versionId !== previousVersionId) {
    throw new Error(
      `previous artifact manifest identifies as ${manifest.profileId}/${manifest.versionId}, expected ${profile.profileId}/${previousVersionId}`,
    )
  }
  return Object.fromEntries(
    Object.entries(manifest.classes).map(([classId, { name, artifact }]) => [
      classId,
      {
        name,
        artifact: {
          sha256: artifact.sha256,
          ...(artifact.encoding && { encoding: artifact.encoding }),
        },
      },
    ]),
  )
}

export async function prepareArtifactRelease(
  input: PrepareArtifactReleaseInput,
  classIdForArtifact: ClassIdForArtifact = async (value) =>
    (
      await getContractClassFromArtifact(
        loadContractArtifact(value as NoirCompiledContract) as ContractArtifact,
      )
    ).id.toString(),
): Promise<PreparedArtifactRelease> {
  const { versionId, entry } = selectedVersion(input.profile, "profile")
  const classes: ArtifactManifest["classes"] = input.previous
    ? carriedClasses(input.profile, input.previous)
    : {}
  const historicalNames = new Set(Object.values(classes).map((item) => item.name))
  const required = requiredClassIds(entry)
  const blobs: PreparedArtifactRelease["blobs"] = []
  const skipped: SkippedArtifact[] = []

  for (const source of input.compiledArtifacts) {
    if (!source.value || typeof source.value !== "object") continue
    const name = (source.value as { name?: unknown }).name
    const functions = (source.value as { functions?: unknown }).functions
    if (typeof name !== "string" || !Array.isArray(functions)) continue

    const classId = (await classIdForArtifact(source.value)).toLowerCase()
    if (!CLASS_ID.test(classId)) {
      throw new Error(`${source.path}: computed invalid class id ${classId}`)
    }
    if (classes[classId]) continue
    if (!historicalNames.has(name) && !required.has(classId)) {
      skipped.push({ name, classId, sourcePath: source.path })
      continue
    }

    const sha256 = digest(source.body)
    classes[classId] = {
      name,
      artifact: { sha256, ...(source.encoding && { encoding: source.encoding }) },
    }
    blobs.push({ body: source.body, sha256, sourcePath: source.path })
  }

  for (const classId of required) {
    if (!classes[classId]) {
      throw new Error(
        `profile ${versionId} requires class ${classId}, but it is neither historical nor present in the compiled artifacts`,
      )
    }
  }

  const manifest = parseArtifactManifest({
    schemaVersion: "1",
    profileId: input.profile.profileId,
    versionId,
    classes: Object.fromEntries(Object.entries(classes).sort(([a], [b]) => a.localeCompare(b))),
  })
  const manifestBody = render(manifest)
  const manifestSha256 = digest(manifestBody)
  const profile = parseConfigProfile({
    ...input.profile,
    versions: {
      [versionId]: { ...entry, artifactManifestSha256: manifestSha256 },
    },
  })

  return { profile, versionId, manifest, manifestBody, manifestSha256, blobs, skipped }
}

function artifactSources(root: string): CompiledArtifactSource[] {
  const sources: CompiledArtifactSource[] = []
  const visit = (path: string) => {
    for (const item of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, item.name)
      if (item.isDirectory()) visit(child)
      else if (item.isFile() && item.name.endsWith(".json")) {
        const body = readFileSync(child, "utf8")
        let value: unknown
        try {
          value = JSON.parse(body)
        } catch (error) {
          throw new Error(`${child}: compiled artifact is not JSON: ${(error as Error).message}`)
        }
        sources.push({ path: child, body, value })
      }
    }
  }
  visit(root)
  return sources.sort((a, b) => a.path.localeCompare(b.path))
}

function writeAtomic(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  writeFileSync(temporary, body)
  renameSync(temporary, path)
}

interface CliArgs {
  profilePath: string
  previousProfilePath?: string
  previousManifestPath?: string
  artifactRoot: string
}

function parseArgs(argv: string[]): CliArgs {
  const values = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (!arg.startsWith("--")) throw new Error(`unknown argument: ${arg}`)
    const value = argv[++i]
    if (!value) throw new Error(`${arg} requires a value`)
    values.set(arg, value)
  }
  const required = (name: string) => {
    const value = values.get(name)
    if (!value) throw new Error(`${name} is required`)
    return value
  }
  const previousProfilePath = values.get("--previous-profile")
  const previousManifestPath = values.get("--previous-manifest")
  if ((previousProfilePath === undefined) !== (previousManifestPath === undefined)) {
    throw new Error("--previous-profile and --previous-manifest come together")
  }
  return {
    profilePath: required("--profile"),
    previousProfilePath,
    previousManifestPath,
    artifactRoot: required("--artifact-root"),
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!statSync(args.artifactRoot).isDirectory()) {
    throw new Error(`${args.artifactRoot} is not a compiled artifact directory`)
  }
  const previous: ArtifactHistory | undefined =
    args.previousProfilePath && args.previousManifestPath
      ? {
          profile: parseConfigProfile(JSON.parse(readFileSync(args.previousProfilePath, "utf8"))),
          manifestBody: readFileSync(args.previousManifestPath, "utf8"),
        }
      : undefined
  const prepared = await prepareArtifactRelease({
    profile: parseConfigProfile(JSON.parse(readFileSync(args.profilePath, "utf8"))),
    previous,
    compiledArtifacts: [...artifactSources(args.artifactRoot), adminAccountArtifactSource()],
  })

  const releaseDir = join(dirname(args.profilePath), "artifact-release")
  const manifestPath = join(releaseDir, `${prepared.versionId}.json`)
  const blobDir = join(releaseDir, prepared.versionId)
  writeAtomic(args.profilePath, render(prepared.profile))
  writeAtomic(manifestPath, prepared.manifestBody)
  for (const blob of prepared.blobs) {
    if (!SHA256.test(blob.sha256)) throw new Error(`invalid artifact digest for ${blob.sourcePath}`)
    writeAtomic(join(blobDir, `${blob.sha256}.json`), blob.body)
  }

  console.log(
    `prepared ${prepared.profile.profileId}/${prepared.versionId}: ${
      Object.keys(prepared.manifest.classes).length
    } classes, ${prepared.blobs.length} new compiled blobs, manifest ${prepared.manifestSha256}`,
  )
  if (prepared.skipped.length > 0) {
    console.log(
      `skipped ${
        prepared.skipped.length
      } compiled classes the profile does not require: ${prepared.skipped
        .map((item) => `${item.name} ${item.classId}`)
        .join(", ")}`,
    )
  }
  console.log(`profile: ${args.profilePath}`)
  console.log(`manifest: ${manifestPath}`)
  if (prepared.blobs.length > 0) console.log(`blobs: ${blobDir}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
