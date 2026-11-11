import { fileURLToPath } from "url"
import { resolve } from "path"
import { S3Client } from "@aws-sdk/client-s3"
import { CloudFrontClient } from "@aws-sdk/client-cloudfront"
import { type FeaturesDocument, parseFeaturesDocument } from "@obsidion/config-client"
import { checkFeatureChains } from "./checkFeatureChains.ts"
import { checkOxideRoles, fetchProfileTarget, loadFeaturesFile, profileTarget } from "./features.ts"
import { loadProfileFile } from "./profiles.ts"
import {
  CURRENT_CACHE_CONTROL,
  GENERATION,
  type PublishObject,
  type PublishPlan,
  digest,
  executePublish,
  resolveGitSha,
} from "./publish.ts"

/**
 * Write one features document to `features/<generation>/current.json`, the only key the store
 * keeps for it: git holds the history, and a rollback is a revert.
 *
 *   pnpm publish:features -- --features features/staging-v6.json --generation v6 --bucket <b> (--profile-url <url> | --profile <file>) [--distribution <id>] [--dry-run]
 *
 * Before any write it refuses a document whose Oxide roles do not resolve in the profile's pinned
 * deployment, or whose chains, contracts or tokens are not live. `--profile` checks against a
 * profile a deploy composed and promoted, which the CDN may not serve yet.
 */

export interface FeaturesPublishOptions {
  featuresPath: string
  bucket: string
  generation: string
  distributionId?: string
  gitSha?: string
  now?: () => Date
}

export type FeaturesPublishPlan = Omit<PublishPlan, "profile"> & { document: FeaturesDocument }

export function planFeaturesPublish(options: FeaturesPublishOptions): FeaturesPublishPlan {
  const { generation } = options
  if (!GENERATION.test(generation))
    throw new Error(`generation "${generation}" must be lowercase alphanumeric + dashes (e.g. v6)`)
  const { document } = loadFeaturesFile(options.featuresPath)
  if (!document.profileId.endsWith(`-${generation}`))
    throw new Error(`${document.profileId} does not belong to generation ${generation}`)
  const stamped = parseFeaturesDocument({
    ...document,
    publishedAt: (options.now?.() ?? new Date()).toISOString(),
    gitSha: resolveGitSha(options.gitSha),
  })
  const key = `features/${generation}/current.json`
  const body = JSON.stringify(stamped, null, 2) + "\n"
  const object: PublishObject = {
    key,
    body,
    cacheControl: CURRENT_CACHE_CONTROL,
    immutable: false,
    sha256: digest(body),
  }
  return {
    document: stamped,
    bucket: options.bucket,
    objects: [object],
    contentType: "application/json",
    distributionId: options.distributionId,
    invalidationPaths: [`/${key}`],
    invalidationCallerReference: `config-service-features-${stamped.profileId}-${stamped.publishedAt}`,
    requiredArtifactObjects: [],
  }
}

interface CliArgs extends FeaturesPublishOptions {
  profile: { url: string } | { file: string }
  dryRun: boolean
}

function parseArgs(argv: string[]): CliArgs {
  let featuresPath: string | undefined
  let profileUrl: string | undefined
  let profileFile: string | undefined
  let bucket = process.env.CONFIG_SERVICE_BUCKET
  let generation = process.env.MANIFEST_AZTEC_VERSION
  let distributionId = process.env.CONFIG_SERVICE_DISTRIBUTION_ID
  let dryRun = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (arg === "--features") featuresPath = argv[++i]
    else if (arg === "--profile-url") profileUrl = argv[++i]
    else if (arg === "--profile") profileFile = argv[++i]
    else if (arg === "--bucket") bucket = argv[++i]
    else if (arg === "--generation") generation = argv[++i]
    else if (arg === "--distribution") distributionId = argv[++i]
    else if (arg === "--dry-run") dryRun = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!featuresPath) throw new Error("--features <path> is required")
  if (!profileUrl === !profileFile)
    throw new Error("exactly one of --profile-url <url> and --profile <file> is required")
  if (!bucket) throw new Error("--bucket (or CONFIG_SERVICE_BUCKET) is required")
  if (!generation) throw new Error("--generation (or MANIFEST_AZTEC_VERSION) is required")
  const profile = profileUrl ? { url: profileUrl } : { file: profileFile! }
  return { featuresPath, profile, bucket, generation, distributionId, dryRun }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const plan = planFeaturesPublish(options)
  const target =
    "url" in options.profile
      ? await fetchProfileTarget(plan.document, options.profile.url)
      : profileTarget(
          plan.document,
          loadProfileFile(options.profile.file).profile,
          options.profile.file,
        )
  const roleErrors = await checkOxideRoles(plan.document, target)
  const { errors, warnings } = await checkFeatureChains(plan.document, target)
  for (const warning of warnings) console.warn(`WARN ${warning}`)
  if (roleErrors.length || errors.length)
    throw new Error([...roleErrors, ...errors].map((e) => `FAIL ${e}`).join("\n"))
  if (options.dryRun) {
    const { objects, document, ...rest } = plan
    console.log(
      JSON.stringify(
        {
          ...rest,
          profileId: document.profileId,
          publishedAt: document.publishedAt,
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
    cloudfront: options.distributionId ? new CloudFrontClient({}) : undefined,
  })
  console.log(`published s3://${plan.bucket}/${plan.objects[0]!.key}`)
  if (options.distributionId)
    console.log(`invalidated ${plan.invalidationPaths.join(", ")} on ${options.distributionId}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
