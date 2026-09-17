import { createHash } from "node:crypto"
import { readFileSync, writeFileSync, appendFileSync, mkdtempSync, rmSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { isDeepStrictEqual } from "node:util"
import { generationDocument } from "./generation-document.mjs"

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const request = JSON.parse(process.env.DESIRED_REQUEST)
if (["canonical-staging", "canonical-production"].includes(request.target)) {
  await import("./canonical-wallet.mjs")
  process.exit(0)
}
const { before: _before, ...identity } = request
const id = hash(JSON.stringify(identity))
if (
  id !== process.env.DESIRED_REQUEST_ID ||
  request.revision !== process.env.GITHUB_SHA ||
  request.target !== "staging"
)
  throw new Error("Desired frontend request identity differs")
if (!/^wallet-gen-[a-z0-9][a-z0-9-]{0,23}$/.test(request.handle))
  throw new Error("Desired frontend requires a staging generation handle")
const generation = request.handle.slice("wallet-gen-".length)
if (
  request.frontendUrl !== `https://${request.handle}.staging.zk.money/` ||
  request.profileId !== `staging-gen-${generation}` ||
  request.profileUrl !== `https://cdn.staging.zk.money/profiles/${request.profileId}.json` ||
  request.testAccounts !== true
)
  throw new Error("Desired frontend host, profile or test-account scope differs")
const bytes = gunzipSync(Buffer.from(request.profileGzipBase64, "base64"), {
  maxOutputLength: 1024 * 1024,
})
if (hash(bytes) !== request.profileSha256) throw new Error("Desired profile checksum differs")
const profile = JSON.parse(bytes)
if (
  profile.profileId !== request.profileId ||
  profile.current !== request.versionId ||
  profile.network !== "testnet"
)
  throw new Error("Desired profile identity differs")
const version = profile.versions[profile.current]
if (
  version.oxide?.portal.toLowerCase() !== request.portal.toLowerCase() ||
  version.oxide?.manifestUrl !== request.manifestUrl
)
  throw new Error("Desired profile selects another deployment")
const file = path.resolve("desired-profile.json")
const publicBytes = (url) => generationDocument(url, request)
const liveProfile = await publicBytes(request.profileUrl)
const preserveHistory = (previous) => {
  if (!previous) return
  const prior = JSON.parse(previous)
  if (prior.profileId !== profile.profileId || prior.network !== profile.network)
    throw new Error("Profile scope changed")
  for (const [id, entry] of Object.entries(prior.versions)) {
    if (!isDeepStrictEqual(profile.versions[id], entry))
      throw new Error(`Historical profile version ${id} changed or disappeared`)
  }
}
preserveHistory(liveProfile)
const liveBuild = await publicBytes(new URL("build-target.json", request.frontendUrl))
const current = liveBuild ? JSON.parse(liveBuild) : null
const alreadyPublished =
  current?.desiredRequest === id &&
  current?.sourceRevision === request.revision &&
  current?.profileSnapshotSha256 === request.profileSha256
if (
  !alreadyPublished &&
  (liveProfile ? hash(liveProfile) : null) !== request.before.profileSha256 &&
  (liveProfile ? hash(liveProfile) : null) !== request.profileSha256
)
  throw new Error("Public profile changed after planning")
if (!alreadyPublished && (liveBuild ? hash(liveBuild) : null) !== request.before.buildTargetSha256)
  throw new Error("Frontend changed after planning")
if (process.argv[2] === "prepare") {
  writeFileSync(file, bytes)
  appendFileSync(
    process.env.GITHUB_ENV,
    `VITE_CONFIG_PROFILE_SNAPSHOT=${file}\nVITE_CONFIG_PROFILE_SHA256=${request.profileSha256}\nVITE_DESIRED_REQUEST=${id}\nVITE_CONFIG_PROFILE_URL=${request.profileUrl}\nVITE_CONFIG_EXPECTED_PROFILE_ID=${request.profileId}\nVITE_SITE_ORIGIN=${request.frontendUrl}\nDESIRED_FRONTEND_HANDLE=${request.handle}\n`,
  )
} else if (process.argv[2] === "publish-profile") {
  const manifest = await publicBytes(request.manifestUrl)
  if (
    !manifest ||
    !JSON.parse(manifest).deployments.some(
      (entry) => entry.portal.toLowerCase() === request.portal.toLowerCase(),
    )
  )
    throw new Error("The desired Oxide deployment is not public")
  const target = JSON.parse(readFileSync("targets/staging.json"))
  const aws = (args) =>
    execFileSync("aws", [...args, "--region", target.awsRegion, "--output", "json"], {
      encoding: "utf8",
    })
  const identity = JSON.parse(aws(["sts", "get-caller-identity"]))
  if (identity.Account !== target.awsAccountId) throw new Error("AWS account differs from staging")
  const facts = execFileSync(
    ".github/scripts/read-ssm-facts.sh",
    ["staging", "config-service/bucket", "config-service/distribution-id"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
  const key = `profiles/${request.profileId}.json`
  const temporary = mkdtempSync(path.join(tmpdir(), "desired-profile-"))
  try {
    const old = path.join(temporary, "old.json")
    let etag
    let absent = false
    try {
      etag = JSON.parse(aws(["s3api", "get-object", "--bucket", facts[0], "--key", key, old])).ETag
    } catch (error) {
      if (!String(error.stderr).includes("NoSuchKey")) throw error
      absent = true
    }
    preserveHistory(absent ? null : readFileSync(old))
    const previousHash = absent ? null : hash(readFileSync(old))
    if (previousHash !== request.profileSha256) {
      if (previousHash !== request.before.profileSha256)
        throw new Error("Stored profile changed after planning")
      writeFileSync(file, bytes)
      aws([
        "s3api",
        "put-object",
        "--bucket",
        facts[0],
        "--key",
        key,
        "--body",
        file,
        "--content-type",
        "application/json",
        "--cache-control",
        "no-cache",
        ...(absent ? ["--if-none-match", "*"] : ["--if-match", etag]),
      ])
    }
    aws(["cloudfront", "create-invalidation", "--distribution-id", facts[1], "--paths", "/" + key])
    const deadline = Date.now() + 300000
    while (hash((await publicBytes(request.profileUrl)) ?? "") !== request.profileSha256) {
      if (Date.now() >= deadline) throw new Error("Profile delivery did not converge")
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
} else {
  throw new Error("Unknown desired frontend operation")
}
