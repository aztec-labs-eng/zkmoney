import { execFileSync } from "child_process"
import { createHash } from "crypto"
import { fileURLToPath } from "url"
import { resolve } from "path"
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront"
import { loadProfileFile } from "./profiles.ts"
import { type ConfigProfile, isSupportedVersion, parseConfigProfile } from "@obsidion/config-client"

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
}

export interface PublishObject {
  key: string
  body: string
  cacheControl: string
  /** Create-only: an existing object must hold these exact bytes, else the publish is refused. */
  immutable: boolean
  metadata?: Record<string, string>
}

export interface PublishPlan {
  profile: ConfigProfile
  bucket: string
  objects: PublishObject[]
  contentType: string
  distributionId?: string
  invalidationPaths: string[]
  invalidationCallerReference: string
}

// Short but shared TTL: a moved `current` must reach consumers within a minute; must-revalidate
// stops stale-if-error extensions from resurrecting a torn-down profile.
const CURRENT_CACHE_CONTROL = "public, max-age=60, must-revalidate"
// A deploy retry may correct the version allocated to that same commit before rolling services.
// Keep version responses revalidating so a downstream cache cannot retain the pre-correction body.
const VERSION_CACHE_CONTROL = "public, max-age=60, must-revalidate"
const GENERATION = /^[a-z0-9][a-z0-9-]*$/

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

  const prefix = `profiles/${options.generation}`
  const objects: PublishObject[] = Object.keys(stamped.versions).map((versionId) => {
    const entry = stamped.versions[versionId]
    const gitSha = isSupportedVersion(entry) ? entry.gitSha : undefined
    return {
      key: `${prefix}/${versionId}.json`,
      body: render(versionDocument(stamped, versionId)),
      cacheControl: VERSION_CACHE_CONTROL,
      immutable: true,
      ...(gitSha === undefined ? {} : { metadata: { gitsha: gitSha } }),
    }
  })
  const currentKey = `${prefix}/current.json`
  objects.push({
    key: currentKey,
    body: render(versionDocument(stamped, stamped.current)),
    cacheControl: CURRENT_CACHE_CONTROL,
    immutable: false,
  })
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
}

function parseArgs(argv: string[]): CliArgs {
  let profilePath: string | undefined
  let bucket = process.env.CONFIG_SERVICE_BUCKET
  let generation = process.env.MANIFEST_AZTEC_VERSION
  let distributionId = process.env.CONFIG_SERVICE_DISTRIBUTION_ID
  let dryRun = false
  let stamp = true
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue // pnpm forwards the script-arg separator verbatim
    if (arg === "--profile") profilePath = argv[++i]
    else if (arg === "--bucket") bucket = argv[++i]
    else if (arg === "--generation") generation = argv[++i]
    else if (arg === "--distribution") distributionId = argv[++i]
    else if (arg === "--dry-run") dryRun = true
    else if (arg === "--no-stamp") stamp = false
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!profilePath) throw new Error("--profile <path> is required")
  if (!bucket) throw new Error("--bucket (or CONFIG_SERVICE_BUCKET) is required")
  if (!generation) throw new Error("--generation (or MANIFEST_AZTEC_VERSION) is required")
  return { profilePath, bucket, generation, distributionId, dryRun, stamp }
}

async function main() {
  const { profilePath, bucket, generation, distributionId, dryRun, stamp } = parseArgs(
    process.argv.slice(2),
  )
  const plan = planPublish({ profilePath, bucket, generation, distributionId, stamp })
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
