// Publish the built front end into the wallet's S3 bucket, under the campaign's subtree, and
// invalidate the wallet's distribution: the campaign is served by the wallet's CDN at /launch
// (docs/campaign/same-origin.md). Run the same way by CI (the `publish` job of
// campaign-frontend.yml, under the wallet tier's deploy role) and by operators. Bucket and
// distribution are read from the SSM facts iac/zkmoney-app publishes (targets/<target>.json names
// the region and prefix), so nothing is fed in by hand. Build first with the environment's
// variables:
//   pnpm build:frontend staging && pnpm publish:frontend staging [dist-dir] [--dry-run]
//   pnpm publish:frontend staging [dist-dir] --preview wallet-pr-1482 [--host-zone staging.zk.money]
//   pnpm publish:frontend prod [dist-dir] --preview wallet-pr-1482 --prod-backed
// A preview lands in the wallet preview's own subtree (previews/wallet-pr-<n>/launch/), so the
// campaign preview is served beside the wallet preview at https://wallet-pr-<n>.<zone>/launch.
// --prod-backed publishes a prod bundle to the STAGING-hosted prod-preview bucket (iac/zkmoney-app's
// web-wallet/prod-preview facts).
// Refuses an index.html whose og:url is not the environment's VITE_SITE_ORIGIN plus the campaign
// path: the exported variable (CI runs both steps in the GitHub environment), else the
// environment's value via gh (an operator run). Not knowing the origin is an error, not a pass;
// --no-origin-check is the override.

import { execFileSync } from "node:child_process"
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import {
  CloudFrontClient,
  CreateInvalidationCommand,
  waitUntilInvalidationCompleted,
} from "@aws-sdk/client-cloudfront"
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm"
import { checkMetricsArtifact } from "@obsidion/metrics-policy/build"
import { CAMPAIGN_BASE_PATH, siteUrl } from "../lib/sitePath"
import { githubEnvironment, selectAwsProfile } from "./aws-profile"
import {
  assertBuiltFor,
  cacheControl,
  contentType,
  planPublish,
  publishKeyPrefix,
} from "./lib/frontend-publish"

const args = process.argv.slice(2)
let dryRun = false
let skipOriginCheck = false
let prodBacked = false
let preview: string | undefined
let hostZone: string | undefined
const positionals: string[] = []
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === "--dry-run") dryRun = true
  else if (arg === "--no-origin-check") skipOriginCheck = true
  else if (arg === "--preview") preview = args[++i]
  else if (arg === "--host-zone") hostZone = args[++i]
  else if (arg === "--prod-backed") prodBacked = true
  else if (arg.startsWith("--")) {
    console.error(`unknown option: ${arg}`)
    process.exit(1)
  } else positionals.push(arg)
}
const [env, dist = "dist"] = positionals
// The campaign is served by a wallet tier's CDN, and only staging and prod have one.
if (!env || !["staging", "prod"].includes(env)) {
  console.error(
    "Usage: pnpm publish:frontend <staging|prod> [dist-dir] [--preview wallet-pr-<number> [--host-zone <zone>] [--prod-backed]] [--dry-run] [--no-origin-check]",
  )
  process.exit(1)
}
if (args.includes("--preview") && !preview) {
  console.error("--preview requires a handle")
  process.exit(1)
}
const keyPrefix = publishKeyPrefix(preview, env, prodBacked)
checkMetricsArtifact(join(dist, "metrics-target.json"), preview ? "preview" : env)

/** The wallet tier hosting the bundle: staging hosts every preview, prod-backed ones included. */
const hostTarget = prodBacked ? "staging" : env
const target = JSON.parse(
  readFileSync(fileURLToPath(new URL(`../../../targets/${hostTarget}.json`, import.meta.url)), "utf8"),
) as { awsRegion: string; ssmPrefix: string }
selectAwsProfile(hostTarget)
const region = process.env.AWS_REGION ?? target.awsRegion

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}
const files = walk(dist)
const keyOf = (file: string) => relative(dist, file).split(sep).join("/")
const plan = planPublish(files.map(keyOf))

/** The origin the bundle must carry: the exported variable (CI), else the GitHub environment's
 * value via gh (an operator run); undefined when neither knows. */
function expectedSiteOrigin(): string | undefined {
  if (process.env.VITE_SITE_ORIGIN) return process.env.VITE_SITE_ORIGIN
  try {
    const value = execFileSync(
      "gh",
      ["variable", "get", "VITE_SITE_ORIGIN", "--env", githubEnvironment(env)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim()
    return value || undefined
  } catch {
    return undefined
  }
}
const siteOrigin = expectedSiteOrigin()
if (!siteOrigin && !skipOriginCheck) {
  console.error(
    `cannot tell which origin ${dist}/index.html should carry: VITE_SITE_ORIGIN is not exported and ` +
      `gh could not read it from ${githubEnvironment(
        env,
      )}; pass --no-origin-check to publish anyway`,
  )
  process.exit(1)
}
assertBuiltFor(readFileSync(join(dist, "index.html"), "utf8"), siteOrigin, env)

const ssm = new SSMClient({ region })
const factPrefix = `${target.ssmPrefix}/facts/web-wallet/${prodBacked ? "prod-preview/" : ""}`
const destinationFacts = prodBacked
  ? ["distribution-id", "host-zone"]
  : preview
    ? ["preview-distribution-id"]
    : ["distribution-id"]
const facts = await ssm.send(
  new GetParametersCommand({
    Names: [`${factPrefix}bucket`, ...destinationFacts.map((name) => `${factPrefix}${name}`)],
  }),
)
if (facts.InvalidParameters?.length) {
  console.error(
    `missing SSM facts ${facts.InvalidParameters.join(", ")}: apply iac/zkmoney-app (${hostTarget}) first`,
  )
  process.exit(1)
}
const fact = (name: string) =>
  facts.Parameters?.find((p) => p.Name === factPrefix + name)?.Value ?? ""
const bucket = fact("bucket")
const distributionId = fact(preview && !prodBacked ? "preview-distribution-id" : "distribution-id")
if ([bucket, distributionId].some((v) => !v || v === "NONE")) {
  console.error(
    `${hostTarget}: web-wallet${preview ? " preview" : ""} facts are not provisioned; apply iac/zkmoney-app first`,
  )
  process.exit(1)
}
const previewZone = prodBacked ? fact("host-zone") : hostZone
const publishedUrl = preview
  ? previewZone
    ? `https://${preview}.${previewZone}${CAMPAIGN_BASE_PATH}`
    : `${preview}'s wallet preview host, at ${CAMPAIGN_BASE_PATH}`
  : siteOrigin
    ? siteUrl(siteOrigin)
    : `the ${env} wallet host, at ${CAMPAIGN_BASE_PATH}`

console.log(
  `${env}: ${files.length} files from ${dist} -> s3://${bucket}/${keyPrefix} (${region}), distribution ${distributionId}`,
)
for (const [i, phase] of plan.phases.entries())
  console.log(`  phase ${i + 1}: ${phase.length} file(s)${i === 2 ? " (index.html)" : ""}`)
console.log(
  preview
    ? "  invalidate: none (preview entrypoints are no-store)"
    : `  invalidate: ${plan.invalidations.join(" ")}`,
)
if (dryRun) process.exit(0)

const s3 = new S3Client({ region })
async function inBatches<T>(
  items: T[],
  size: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(run))
}
for (const phase of plan.phases) {
  await inBatches(phase, 16, async (key) => {
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: keyPrefix + key,
        Body: readFileSync(join(dist, ...key.split("/"))),
        ContentType: contentType(key),
        CacheControl: cacheControl(key),
      }),
    )
  })
}
console.log(`uploaded ${files.length} files`)

if (!preview) {
  // CloudFront is global; its API lives in us-east-1.
  const cloudfront = new CloudFrontClient({ region: "us-east-1" })
  const invalidation = await cloudfront.send(
    new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: `publish-campaign-${env}-${Date.now()}`,
        Paths: { Quantity: plan.invalidations.length, Items: plan.invalidations },
      },
    }),
  )
  const id = invalidation.Invalidation?.Id ?? ""
  console.log(`invalidation ${id}: waiting`)
  await waitUntilInvalidationCompleted(
    { client: cloudfront, maxWaitTime: 600 },
    { DistributionId: distributionId, Id: id },
  )
}
console.log(`published: ${publishedUrl} serves the new index.html`)
// The deployment URL for the GitHub environment record when run by CI.
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `site_url=${publishedUrl}\n`)
