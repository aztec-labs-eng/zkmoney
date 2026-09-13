// Publish the built front end to an environment's S3 bucket and invalidate its CloudFront
// distribution: the AWS counterpart of deploy-frontend.ts (Vercel), run the same way by CI
// (the `publish` job of deploy-launch-campaign.yml) and by operators. Bucket and distribution are read from the
// SSM facts iac/launch-campaign publishes, so nothing is fed in by hand; credentials come from the
// environment argument (scripts/aws-profile.ts). Build first with the environment's variables:
//   pnpm build:frontend staging && pnpm publish:frontend staging [dist-dir] [--dry-run]
//   pnpm publish:frontend staging [dist-dir] --preview pr-1482
// Refuses an index.html whose og:url is not the environment's VITE_SITE_ORIGIN: the exported
// variable (CI runs both steps in the GitHub environment), else the environment's value via gh (an
// operator run). Not knowing the origin is an error, not a pass; --no-origin-check is the override.

import { execFileSync } from "node:child_process"
import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, join, relative, sep } from "node:path"
import {
  CloudFrontClient,
  CreateInvalidationCommand,
  waitUntilInvalidationCompleted,
} from "@aws-sdk/client-cloudfront"
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm"
import { checkMetricsArtifact } from "../../../scripts/metrics/build.mjs"
import { defaultRegion, githubEnvironment, selectAwsProfile } from "./aws-profile"
import {
  assertBuiltFor,
  cacheControl,
  contentType,
  planPublish,
  planRumPublish,
  previewKeyPrefix,
} from "./lib/frontend-publish"

const args = process.argv.slice(2)
let dryRun = false
let skipOriginCheck = false
let preview: string | undefined
const positionals: string[] = []
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === "--dry-run") dryRun = true
  else if (arg === "--no-origin-check") skipOriginCheck = true
  else if (arg === "--preview") preview = args[++i]
  else if (arg.startsWith("--")) {
    console.error(`unknown option: ${arg}`)
    process.exit(1)
  } else positionals.push(arg)
}
const [env, dist = "dist"] = positionals
if (!env || !["dev", "staging", "prod"].includes(env)) {
  console.error(
    "Usage: pnpm publish:frontend <dev|staging|prod> [dist-dir] [--preview pr-<number>] [--dry-run] [--no-origin-check]",
  )
  process.exit(1)
}
if (args.includes("--preview") && !preview) {
  console.error("--preview requires a handle")
  process.exit(1)
}
checkMetricsArtifact(join(dist, "metrics-target.json"), env)
selectAwsProfile(env)
const region = process.env.AWS_REGION ?? defaultRegion(env)
const keyPrefix = previewKeyPrefix(preview, env)

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}
const keyOf = (file: string) => relative(dist, file).split(sep).join("/")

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
const factPrefix = `/launch-campaign/${env}/facts/frontend/`
const destinationFacts = preview
  ? ["preview-distribution-id", "preview-host-zone"]
  : ["distribution-id", "site-url"]
const facts = await ssm.send(
  new GetParametersCommand({
    Names: [`${factPrefix}bucket`, ...destinationFacts.map((name) => `${factPrefix}${name}`)],
  }),
)
if (facts.InvalidParameters?.length) {
  console.error(
    `missing SSM facts ${facts.InvalidParameters.join(", ")}: apply iac/launch-campaign first`,
  )
  process.exit(1)
}
const fact = (name: string) =>
  facts.Parameters?.find((p) => p.Name === factPrefix + name)?.Value ?? ""
const bucket = fact("bucket")
const distributionId = fact(preview ? "preview-distribution-id" : "distribution-id")
const previewHostZone = preview ? fact("preview-host-zone") : ""
const siteUrl = preview ? `https://${preview}.${previewHostZone}` : fact("site-url")
if (
  [bucket, distributionId, siteUrl, ...(preview ? [previewHostZone] : [])].some(
    (v) => !v || v === "NONE",
  )
) {
  console.error(
    `${env}: front-end${
      preview ? " preview" : ""
    } facts are not provisioned; apply iac/launch-campaign first`,
  )
  process.exit(1)
}

const rumPrefix = `/launch-campaign/${env}/facts/rum/`
const rumFactNames = [
  "app-monitor-id",
  "collection-enabled",
  "identity-pool-id",
  "region",
  "session-sample-rate",
  "source-map-bucket",
]
const rumFacts = await ssm.send(
  new GetParametersCommand({ Names: rumFactNames.map((name) => `${rumPrefix}${name}`) }),
)
const rumFact = (name: string) =>
  rumFacts.Parameters?.find((parameter) => parameter.Name === rumPrefix + name)?.Value ?? ""
const releaseId = (
  process.env.GITHUB_SHA || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" })
).trim()
const rumRequested = !preview && rumFact("collection-enabled") === "true"
const rumPlan = planRumPublish(
  Object.fromEntries(rumFactNames.map((name) => [name, rumFact(name)])),
  releaseId,
  rumRequested,
)
if (rumRequested && !rumPlan.config.enabled)
  console.warn(`${env}: RUM collection requested but monitor facts are unavailable; publishing disabled`)
writeFileSync(
  join(dist, "rum-config.json"),
  JSON.stringify(rumPlan.config) + "\n",
)

const files = walk(dist)
const sourceMaps = files.filter((file) => file.endsWith(".map"))
const publicFiles = files.filter((file) => !file.endsWith(".map"))
const plan = planPublish(publicFiles.map(keyOf))

console.log(
  `${env}: ${publicFiles.length} public files from ${dist} -> s3://${bucket}/${keyPrefix} (${region}), distribution ${distributionId}`,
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
if (rumPlan.config.enabled) {
  if (sourceMaps.length === 0)
    throw new Error(`no browser source maps found for release ${releaseId}`)
  const sourceMapBucket = rumPlan.sourceMapBucket!
  await inBatches(sourceMaps, 16, async (file) => {
    await s3.send(
      new PutObjectCommand({
        Bucket: sourceMapBucket,
        Key: `${releaseId}/${basename(file)}`,
        Body: readFileSync(file),
        ContentType: "application/json",
        CacheControl: "private,no-store",
      }),
    )
  })
  console.log(`uploaded ${sourceMaps.length} private source map(s) for ${releaseId}`)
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
console.log(`uploaded ${publicFiles.length} public files`)

if (!preview) {
  // CloudFront is global; its API lives in us-east-1.
  const cloudfront = new CloudFrontClient({ region: "us-east-1" })
  const invalidation = await cloudfront.send(
    new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: `publish-${env}-${Date.now()}`,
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
console.log(`published: ${siteUrl} serves the new index.html`)
// The deployment URL for the GitHub environment record when run by CI.
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `site_url=${siteUrl}\n`)
