import { execFileSync } from "child_process"
import { createHash } from "crypto"
import { fileURLToPath } from "url"
import { resolve } from "path"
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront"
import { readFileSync } from "fs"
import { loadProfileFile } from "./profiles.ts"
import {
  type ArtifactManifest,
  type ConfigProfile,
  isSupportedVersion,
  parseArtifactManifest,
  parseConfigProfile,
} from "@obsidion/config-client"

/**
 * Explode one profile document into the store's layout: every version as its own document at
 * profiles/<generation>/<x.y.z>.json (a complete profile whose only entry is that version), and current.json beside
 * them as a byte copy of the one `current` names. Bucket, distribution and generation arrive as flags or env;
 * deliberately no environment-name switch anywhere, so one invocation shape serves every tier.
 *
 *   pnpm publish:profile -- --profile profiles/staging-v5.json --generation v5 --bucket <b> --distribution <id> [--dry-run] [--no-stamp]
 *
 * A version object already in the store is left alone when its bytes match ours and refused when they differ:
 * versions are immutable, so a changed one is a new key. Feeding a legacy multi-version document through here with
 * --no-stamp is the store migration, and that rule is what makes re-running it safe.
 */

export interface PublishOptions {
  profilePath: string
  bucket: string
  /** The rollup generation the document publishes under — the deploy's MANIFEST_AZTEC_VERSION, e.g. `v5`. */
  generation: string
  distributionId?: string
  stamp?: boolean
  gitSha?: string
  now?: () => Date
  artifactManifestPaths?: string[]
  artifactBlobPaths?: string[]
  /** Public CDN origin for this bucket, e.g. https://cdn.staging.zk.money. */
  publicOrigin?: string
}

export interface PublishObject {
  key: string
  body: string
  cacheControl: string
  /** Create-only: an existing object must hold these exact bytes, else the publish is refused. */
  immutable: boolean
  sha256: string
  metadata?: Record<string, string>
}

export interface RequiredArtifactObject {
  key: string
  sha256: string
}

export interface PublishPlan {
  profile: ConfigProfile
  bucket: string
  objects: PublishObject[]
  contentType: string
  distributionId?: string
  invalidationPaths: string[]
  invalidationCallerReference: string
  /** Manifest references carried forward without a local blob; verified before any write. */
  requiredArtifactObjects: RequiredArtifactObject[]
}

// Short but shared TTL: a moved `current` must reach consumers within a minute; must-revalidate
// stops stale-if-error extensions from resurrecting a torn-down profile.
const CURRENT_CACHE_CONTROL = "public, max-age=60, must-revalidate"
// A deploy retry may correct the version allocated to that same commit before rolling services.
// Keep version responses revalidating so a downstream cache cannot retain the pre-correction body.
const VERSION_CACHE_CONTROL = "public, max-age=60, must-revalidate"
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
const GENERATION = /^[a-z0-9][a-z0-9-]*$/
const SHA256 = /^[0-9a-f]{64}$/

const digest = (body: string) => createHash("sha256").update(body).digest("hex")

function publicOrigin(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const url = new URL(value)
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("publicOrigin must be a bare HTTPS origin without credentials")
  }
  return url.origin
}

interface LoadedManifest {
  body: string
  sha256: string
  manifest: ArtifactManifest
}

function loadArtifactManifests(paths: string[]): LoadedManifest[] {
  return paths.map((path) => {
    const body = readFileSync(path, "utf8")
    let data: unknown
    try {
      data = JSON.parse(body)
    } catch (error) {
      throw new Error(`${path}: artifact manifest is not JSON: ${(error as Error).message}`)
    }
    return { body, sha256: digest(body), manifest: parseArtifactManifest(data) }
  })
}

function resolveGitSha(explicit?: string): string {
  if (explicit) return explicit
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
}

/** The document the store holds for one version: the same envelope, that entry alone, naming itself. */
export function versionDocument(profile: ConfigProfile, versionId: string): ConfigProfile {
  if (!Object.hasOwn(profile.versions, versionId)) {
    throw new Error(`version "${versionId}" is not in profile "${profile.profileId}"`)
  }
  return parseConfigProfile({
    ...profile,
    current: versionId,
    versions: { [versionId]: profile.versions[versionId] },
  })
}

const render = (doc: ConfigProfile) => JSON.stringify(doc, null, 2) + "\n"

export function planPublish(options: PublishOptions): PublishPlan {
  if (!GENERATION.test(options.generation)) {
    throw new Error(
      `generation "${options.generation}" must be lowercase alphanumeric + dashes (e.g. v5)`,
    )
  }
  const { profile } = loadProfileFile(options.profilePath)
  const stamp = options.stamp ?? true
  const stamped: ConfigProfile = stamp
    ? parseConfigProfile({
        ...profile,
        publishedAt: (options.now?.() ?? new Date()).toISOString(),
        gitSha: resolveGitSha(options.gitSha),
      })
    : profile

  const origin = publicOrigin(options.publicOrigin)
  const loadedManifests = loadArtifactManifests(options.artifactManifestPaths ?? [])
  if (loadedManifests.length > 0 && !origin) {
    throw new Error("publicOrigin is required when artifact manifests are published")
  }
  const manifestsByVersion = new Map<string, LoadedManifest>()
  const artifactReferences = new Map<string, RequiredArtifactObject>()
  for (const loaded of loadedManifests) {
    const { manifest } = loaded
    if (manifest.profileId !== stamped.profileId) {
      throw new Error(
        `artifact manifest ${manifest.versionId} identifies as ${manifest.profileId}, expected ${stamped.profileId}`,
      )
    }
    if (manifestsByVersion.has(manifest.versionId)) {
      throw new Error(`duplicate artifact manifest for version ${manifest.versionId}`)
    }
    const entry = stamped.versions[manifest.versionId]
    if (!entry || !isSupportedVersion(entry)) {
      throw new Error(
        `artifact manifest version ${manifest.versionId} is not a supported profile entry`,
      )
    }
    if (entry.artifactManifestSha256 !== loaded.sha256) {
      throw new Error(
        `profile version ${manifest.versionId} pins artifact manifest ${
          entry.artifactManifestSha256 ?? "<missing>"
        }, got ${loaded.sha256}`,
      )
    }
    manifestsByVersion.set(manifest.versionId, loaded)
    for (const item of Object.values(manifest.classes)) {
      const { sha256, url } = item.artifact
      const expectedUrl = `${origin}/artifacts/${options.generation}/${sha256}.json`
      if (url !== expectedUrl) {
        throw new Error(`artifact ${sha256} URL must be ${expectedUrl}, got ${url}`)
      }
      artifactReferences.set(sha256, {
        key: `artifacts/${options.generation}/${sha256}.json`,
        sha256,
      })
    }
  }
  for (const [versionId, entry] of Object.entries(stamped.versions)) {
    if (!isSupportedVersion(entry) || !entry.artifactManifestSha256) continue
    if (!manifestsByVersion.has(versionId)) {
      throw new Error(
        `profile version ${versionId} pins an artifact manifest but none was supplied`,
      )
    }
  }

  const localArtifactObjects = new Map<string, PublishObject>()
  for (const path of options.artifactBlobPaths ?? []) {
    const body = readFileSync(path, "utf8")
    const sha256 = digest(body)
    const reference = artifactReferences.get(sha256)
    if (!reference)
      throw new Error(`${path}: artifact ${sha256} is not referenced by a supplied manifest`)
    if (!localArtifactObjects.has(sha256)) {
      localArtifactObjects.set(sha256, {
        key: reference.key,
        body,
        sha256,
        cacheControl: IMMUTABLE_CACHE_CONTROL,
        immutable: true,
      })
    }
  }

  const prefix = `profiles/${options.generation}`
  const versionObjects: PublishObject[] = Object.keys(stamped.versions).map((versionId) => {
    const entry = stamped.versions[versionId]
    const gitSha = isSupportedVersion(entry) ? entry.gitSha : undefined
    const body = render(versionDocument(stamped, versionId))
    return {
      key: `${prefix}/${versionId}.json`,
      body,
      sha256: digest(body),
      cacheControl: VERSION_CACHE_CONTROL,
      immutable: true,
      ...(gitSha === undefined ? {} : { metadata: { gitsha: gitSha } }),
    }
  })
  const currentKey = `${prefix}/current.json`
  const currentBody = render(versionDocument(stamped, stamped.current))
  const currentObject: PublishObject = {
    key: currentKey,
    body: currentBody,
    sha256: digest(currentBody),
    cacheControl: CURRENT_CACHE_CONTROL,
    immutable: false,
  }
  const manifestObjects: PublishObject[] = [...manifestsByVersion.values()].map((loaded) => ({
    key: `artifacts/${options.generation}/${loaded.manifest.versionId}.json`,
    body: loaded.body,
    sha256: loaded.sha256,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
    immutable: true,
  }))
  const objects = [
    ...localArtifactObjects.values(),
    ...manifestObjects,
    ...versionObjects,
    currentObject,
  ]
  const requiredArtifactObjects = [...artifactReferences.entries()]
    .filter(([sha256]) => !localArtifactObjects.has(sha256))
    .map(([, requirement]) => requirement)
  const invalidationPaths = [`/${currentKey}`]
  const invalidationScope = createHash("sha256")
    .update(JSON.stringify(invalidationPaths))
    .digest("hex")
    .slice(0, 12)
  return {
    profile: stamped,
    bucket: options.bucket,
    objects,
    contentType: "application/json",
    distributionId: options.distributionId,
    invalidationPaths,
    requiredArtifactObjects,
    // publishedAt keeps retries idempotent; the path digest separates the per-version layout from
    // an earlier publication of the same unstamped profile at its legacy flat path.
    invalidationCallerReference: `config-service-${stamped.profileId}-${stamped.publishedAt}-${invalidationScope}`,
  }
}

export interface PublishClients {
  s3: Pick<S3Client, "send">
  cloudfront?: Pick<CloudFrontClient, "send">
}

const isPreconditionFailed = (e: unknown) =>
  (e as { name?: string; $metadata?: { httpStatusCode?: number } }).name === "PreconditionFailed" ||
  (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412

export async function executePublish(plan: PublishPlan, clients: PublishClients): Promise<void> {
  for (const required of plan.requiredArtifactObjects) {
    const existing = await clients.s3.send(
      new GetObjectCommand({ Bucket: plan.bucket, Key: required.key }) as Parameters<
        S3Client["send"]
      >[0],
    )
    const body = await (
      existing as { Body?: { transformToString(): Promise<string> } }
    ).Body?.transformToString()
    if (body === undefined || digest(body) !== required.sha256) {
      throw new Error(
        `s3://${plan.bucket}/${required.key} is missing or differs from ${required.sha256}`,
      )
    }
  }
  for (const object of plan.objects) {
    const put = new PutObjectCommand({
      Bucket: plan.bucket,
      Key: object.key,
      Body: object.body,
      ContentType: plan.contentType,
      CacheControl: object.cacheControl,
      ...(object.metadata === undefined ? {} : { Metadata: object.metadata }),
      ...(object.immutable ? { IfNoneMatch: "*" } : {}),
    })
    try {
      await clients.s3.send(put as Parameters<S3Client["send"]>[0])
    } catch (e) {
      if (!object.immutable || !isPreconditionFailed(e)) throw e
      const existing = await clients.s3.send(
        new GetObjectCommand({ Bucket: plan.bucket, Key: object.key }) as Parameters<
          S3Client["send"]
        >[0],
      )
      const body = await (
        existing as { Body?: { transformToString(): Promise<string> } }
      ).Body?.transformToString()
      if (body !== object.body) {
        throw new Error(
          `s3://${plan.bucket}/${object.key} exists with different content — versions are immutable; ` +
            "publish the change under a new version id",
        )
      }
    }
  }
  if (plan.distributionId) {
    if (!clients.cloudfront) throw new Error("distributionId set but no CloudFront client supplied")
    await clients.cloudfront.send(
      new CreateInvalidationCommand({
        DistributionId: plan.distributionId,
        InvalidationBatch: {
          CallerReference: plan.invalidationCallerReference,
          Paths: { Quantity: plan.invalidationPaths.length, Items: plan.invalidationPaths },
        },
      }) as Parameters<CloudFrontClient["send"]>[0],
    )
  }
}

interface CliArgs {
  profilePath: string
  bucket: string
  generation: string
  distributionId?: string
  dryRun: boolean
  stamp: boolean
  artifactManifestPaths: string[]
  artifactBlobPaths: string[]
  publicOrigin?: string
  artifactsOnly: boolean
}

function parseArgs(argv: string[]): CliArgs {
  let profilePath: string | undefined
  let bucket = process.env.CONFIG_SERVICE_BUCKET
  let generation = process.env.MANIFEST_AZTEC_VERSION
  let distributionId = process.env.CONFIG_SERVICE_DISTRIBUTION_ID
  let dryRun = false
  let stamp = true
  const artifactManifestPaths: string[] = []
  const artifactBlobPaths: string[] = []
  let publicOrigin = process.env.CONFIG_SERVICE_PUBLIC_ORIGIN
  let artifactsOnly = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue // pnpm forwards the script-arg separator verbatim
    if (arg === "--profile") profilePath = argv[++i]
    else if (arg === "--bucket") bucket = argv[++i]
    else if (arg === "--generation") generation = argv[++i]
    else if (arg === "--distribution") distributionId = argv[++i]
    else if (arg === "--dry-run") dryRun = true
    else if (arg === "--no-stamp") stamp = false
    else if (arg === "--artifact-manifest") artifactManifestPaths.push(argv[++i])
    else if (arg === "--artifact-blob") artifactBlobPaths.push(argv[++i])
    else if (arg === "--public-origin") publicOrigin = argv[++i]
    else if (arg === "--artifacts-only") artifactsOnly = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!profilePath) throw new Error("--profile <path> is required")
  if (!bucket) throw new Error("--bucket (or CONFIG_SERVICE_BUCKET) is required")
  if (!generation) throw new Error("--generation (or MANIFEST_AZTEC_VERSION) is required")
  return {
    profilePath,
    bucket,
    generation,
    distributionId,
    dryRun,
    stamp,
    artifactManifestPaths,
    artifactBlobPaths,
    publicOrigin,
    artifactsOnly,
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const { bucket, distributionId, dryRun, artifactsOnly } = options
  const fullPlan = planPublish(options)
  if (artifactsOnly && !options.artifactManifestPaths.length) {
    throw new Error("--artifacts-only requires at least one --artifact-manifest")
  }
  const plan: PublishPlan = artifactsOnly
    ? {
        ...fullPlan,
        objects: fullPlan.objects.filter((object) => object.key.startsWith("artifacts/")),
        distributionId: undefined,
        invalidationPaths: [],
      }
    : fullPlan
  if (dryRun) {
    const { objects, profile: _profile, ...rest } = plan
    console.log(
      JSON.stringify(
        {
          ...rest,
          profileId: plan.profile.profileId,
          publishedAt: plan.profile.publishedAt,
          objects: objects.map(({ body: _body, ...o }) => o),
        },
        null,
        2,
      ),
    )
    return
  }
  await executePublish(plan, {
    s3: new S3Client({}),
    cloudfront: distributionId ? new CloudFrontClient({}) : undefined,
  })
  for (const object of plan.objects) console.log(`published s3://${plan.bucket}/${object.key}`)
  if (distributionId)
    console.log(`invalidated ${plan.invalidationPaths.join(", ")} on ${distributionId}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
