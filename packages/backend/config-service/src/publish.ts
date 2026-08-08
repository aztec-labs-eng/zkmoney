import { execFileSync } from "child_process"
import { fileURLToPath } from "url"
import { resolve } from "path"
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront"
import { loadProfileFile } from "./profiles.ts"
import { type ConfigProfile, parseConfigProfile } from "./schema.ts"

/**
 * Publishes one profile document to the config-service bucket and invalidates its edge cache.
 * Bucket/distribution arrive as flags or env (CONFIG_SERVICE_BUCKET / CONFIG_SERVICE_DISTRIBUTION_ID)
 * — deliberately no environment-name switch anywhere, so the same invocation shape serves every
 * tier once prod and staging converge on one parameterized root.
 *
 *   pnpm publish:profile -- --profile profiles/testnet.json --bucket <b> --distribution <id> [--dry-run]
 */

export interface PublishOptions {
  profilePath: string
  bucket: string
  distributionId?: string
  /** Refresh publishedAt (now) and gitSha (GITHUB_SHA, else `git rev-parse HEAD`) before upload. Default true. */
  stamp?: boolean
  gitSha?: string
  now?: () => Date
}

export interface PublishPlan {
  profile: ConfigProfile
  bucket: string
  key: string
  body: string
  contentType: string
  cacheControl: string
  distributionId?: string
  invalidationPaths: string[]
}

// Short but shared TTL: a canonical flip must land within a minute; must-revalidate stops
// stale-if-error extensions from resurrecting a torn-down profile.
const CACHE_CONTROL = "public, max-age=60, must-revalidate"

function resolveGitSha(explicit?: string): string {
  if (explicit) return explicit
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
}

export function planPublish(options: PublishOptions): PublishPlan {
  const { profile } = loadProfileFile(options.profilePath)
  const stamp = options.stamp ?? true
  const stamped: ConfigProfile = stamp
    ? parseConfigProfile(
        {
          ...profile,
          publishedAt: (options.now?.() ?? new Date()).toISOString(),
          gitSha: resolveGitSha(options.gitSha),
        },
        "strict",
      )
    : profile
  const key = `profiles/${stamped.profileId}.json`
  return {
    profile: stamped,
    bucket: options.bucket,
    key,
    body: JSON.stringify(stamped, null, 2) + "\n",
    contentType: "application/json",
    cacheControl: CACHE_CONTROL,
    distributionId: options.distributionId,
    invalidationPaths: [`/${key}`],
  }
}

export interface PublishClients {
  s3: Pick<S3Client, "send">
  cloudfront?: Pick<CloudFrontClient, "send">
}

export async function executePublish(plan: PublishPlan, clients: PublishClients): Promise<void> {
  await clients.s3.send(
    new PutObjectCommand({
      Bucket: plan.bucket,
      Key: plan.key,
      Body: plan.body,
      ContentType: plan.contentType,
      CacheControl: plan.cacheControl,
    }) as Parameters<S3Client["send"]>[0],
  )
  if (plan.distributionId) {
    if (!clients.cloudfront) throw new Error("distributionId set but no CloudFront client supplied")
    await clients.cloudfront.send(
      new CreateInvalidationCommand({
        DistributionId: plan.distributionId,
        InvalidationBatch: {
          CallerReference: `config-service-${plan.profile.profileId}-${plan.profile.publishedAt}`,
          Paths: { Quantity: plan.invalidationPaths.length, Items: plan.invalidationPaths },
        },
      }) as Parameters<CloudFrontClient["send"]>[0],
    )
  }
}

function parseArgs(argv: string[]): { profilePath: string; bucket: string; distributionId?: string; dryRun: boolean; stamp: boolean } {
  let profilePath: string | undefined
  let bucket = process.env.CONFIG_SERVICE_BUCKET
  let distributionId = process.env.CONFIG_SERVICE_DISTRIBUTION_ID
  let dryRun = false
  let stamp = true
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue // pnpm forwards the script-arg separator verbatim
    if (arg === "--profile") profilePath = argv[++i]
    else if (arg === "--bucket") bucket = argv[++i]
    else if (arg === "--distribution") distributionId = argv[++i]
    else if (arg === "--dry-run") dryRun = true
    else if (arg === "--no-stamp") stamp = false
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!profilePath) throw new Error("--profile <path> is required")
  if (!bucket) throw new Error("--bucket (or CONFIG_SERVICE_BUCKET) is required")
  return { profilePath, bucket, distributionId, dryRun, stamp }
}

async function main() {
  const { profilePath, bucket, distributionId, dryRun, stamp } = parseArgs(process.argv.slice(2))
  const plan = planPublish({ profilePath, bucket, distributionId, stamp })
  if (dryRun) {
    const { body: _body, profile: _profile, ...rest } = plan
    console.log(JSON.stringify({ ...rest, profileId: plan.profile.profileId, publishedAt: plan.profile.publishedAt }, null, 2))
    return
  }
  await executePublish(plan, {
    s3: new S3Client({}),
    cloudfront: distributionId ? new CloudFrontClient({}) : undefined,
  })
  console.log(`published ${plan.profile.profileId} → s3://${plan.bucket}/${plan.key}`)
  if (distributionId) console.log(`invalidated ${plan.invalidationPaths.join(", ")} on ${distributionId}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
