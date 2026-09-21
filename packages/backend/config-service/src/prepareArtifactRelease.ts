import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import {
  parseArtifactManifest,
  parseConfigProfile,
  type ArtifactManifest,
  type ConfigProfile,
} from "@obsidion/config-client"

const SHA256 = /^[0-9a-f]{64}$/
const CLASS_ID = /^0x[0-9a-f]{64}$/

const digest = (body: string) => createHash("sha256").update(body).digest("hex")
const render = (value: unknown) => JSON.stringify(value, null, 2) + "\n"

export interface CompiledArtifactSource {
  path: string
  body: string
  value: unknown
}

export interface PrepareArtifactReleaseInput {
  profile: ConfigProfile
  previousProfile: ConfigProfile
  previousManifestBody: string
  compiledArtifacts: CompiledArtifactSource[]
  generation: string
}

export interface PreparedArtifactRelease {
  profile: ConfigProfile
  versionId: string
  manifest: ArtifactManifest
  manifestBody: string
  manifestSha256: string
  blobs: Array<{ body: string; sha256: string; sourcePath: string }>
}

type ClassIdForArtifact = (artifact: unknown) => Promise<string>

function selectedVersion(profile: ConfigProfile, label: string) {
  const ids = Object.keys(profile.versions)
  if (ids.length !== 1 || ids[0] !== profile.current) {
    throw new Error(`${label} must contain only its selected version`)
  }
  return { versionId: profile.current, entry: profile.versions[profile.current]! }
}

function collectClassIds(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectClassIds(item, found)
    return found
  }
  if (!value || typeof value !== "object") return found
  for (const [key, child] of Object.entries(value)) {
    if (key === "classId" && typeof child === "string" && CLASS_ID.test(child)) {
      found.add(child)
    } else {
      collectClassIds(child, found)
    }
  }
  return found
}

function artifactOrigin(manifest: ArtifactManifest, generation: string): string {
  let origin: string | undefined
  for (const entry of Object.values(manifest.classes)) {
    const { sha256, url } = entry.artifact
    const parsed = new URL(url)
    const expectedPath = `/artifacts/${generation}/${sha256}.json`
    if (parsed.pathname !== expectedPath || parsed.search || parsed.hash) {
      throw new Error(`previous artifact ${sha256} URL must end in ${expectedPath}`)
    }
    if (origin && parsed.origin !== origin) {
      throw new Error(`previous artifact manifest mixes public origins`)
    }
    origin = parsed.origin
  }
  if (!origin) throw new Error("previous artifact manifest has no classes to carry forward")
  return origin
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
  const { versionId: previousVersionId, entry: previousEntry } = selectedVersion(
    input.previousProfile,
    "previous profile",
  )
  if (input.profile.profileId !== input.previousProfile.profileId) {
    throw new Error(
      `profile ${input.profile.profileId} cannot carry history from ${input.previousProfile.profileId}`,
    )
  }

  const previousSha256 = digest(input.previousManifestBody)
  if (!previousEntry.artifactManifestSha256) {
    throw new Error(
      `previous profile ${previousVersionId} has no artifact manifest pin; bootstrap it before deploying another version`,
    )
  }
  if (previousEntry.artifactManifestSha256 !== previousSha256) {
    throw new Error(
      `previous profile pins artifact manifest ${previousEntry.artifactManifestSha256}, got ${previousSha256}`,
    )
  }
  const previousManifest = parseArtifactManifest(JSON.parse(input.previousManifestBody))
  if (
    previousManifest.profileId !== input.profile.profileId ||
    previousManifest.versionId !== previousVersionId
  ) {
    throw new Error(
      `previous artifact manifest identifies as ${previousManifest.profileId}/${previousManifest.versionId}, expected ${input.profile.profileId}/${previousVersionId}`,
    )
  }

  const origin = artifactOrigin(previousManifest, input.generation)
  const classes = { ...previousManifest.classes }
  const historicalNames = new Set(Object.values(classes).map((item) => item.name))
  const requiredClassIds = collectClassIds(entry.contracts)
  const blobs: PreparedArtifactRelease["blobs"] = []

  for (const source of input.compiledArtifacts) {
    if (!source.value || typeof source.value !== "object") continue
    const name = (source.value as { name?: unknown }).name
    const functions = (source.value as { functions?: unknown }).functions
    if (typeof name !== "string" || !Array.isArray(functions)) continue

    const classId = (await classIdForArtifact(source.value)).toLowerCase()
    if (!CLASS_ID.test(classId)) {
      throw new Error(`${source.path}: computed invalid class id ${classId}`)
    }
    if (!historicalNames.has(name) && !requiredClassIds.has(classId)) continue
    if (classes[classId]) continue

    const sha256 = digest(source.body)
    classes[classId] = {
      name,
      artifact: {
        url: `${origin}/artifacts/${input.generation}/${sha256}.json`,
        sha256,
      },
    }
    blobs.push({ body: source.body, sha256, sourcePath: source.path })
  }

  for (const classId of requiredClassIds) {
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

  return { profile, versionId, manifest, manifestBody, manifestSha256, blobs }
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
  previousProfilePath: string
  previousManifestPath: string
  artifactRoot: string
  generation: string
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
  return {
    profilePath: required("--profile"),
    previousProfilePath: required("--previous-profile"),
    previousManifestPath: required("--previous-manifest"),
    artifactRoot: required("--artifact-root"),
    generation: required("--generation"),
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!statSync(args.artifactRoot).isDirectory()) {
    throw new Error(`${args.artifactRoot} is not a compiled artifact directory`)
  }
  const prepared = await prepareArtifactRelease({
    profile: parseConfigProfile(JSON.parse(readFileSync(args.profilePath, "utf8"))),
    previousProfile: parseConfigProfile(JSON.parse(readFileSync(args.previousProfilePath, "utf8"))),
    previousManifestBody: readFileSync(args.previousManifestPath, "utf8"),
    compiledArtifacts: artifactSources(args.artifactRoot),
    generation: args.generation,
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
