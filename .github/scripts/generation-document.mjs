import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

export async function generationDocument(url, { profileId, handle }) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), cache: "no-store" })
  if (response.ok) return Buffer.from(await response.arrayBuffer())
  if (![403, 404].includes(response.status))
    throw new Error(`Deployment observation HTTP ${response.status}`)
  let service, key
  if (String(url) === `https://cdn.staging.zk.money/profiles/${profileId}.json`) {
    service = "config-service"
    key = `profiles/${profileId}.json`
  } else if (String(url) === `https://${handle}.staging.zk.money/build-target.json`) {
    service = "web-wallet"
    key = `generations/${handle}/build-target.json`
  } else throw new Error(`Deployment observation HTTP ${response.status}`)
  const target = JSON.parse(readFileSync("targets/staging.json"))
  const aws = (args) =>
    JSON.parse(
      execFileSync("aws", [...args, "--region", target.awsRegion, "--output", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    )
  if (aws(["sts", "get-caller-identity"]).Account !== target.awsAccountId)
    throw new Error("AWS account differs from staging")
  const bucket = execFileSync(
    ".github/scripts/read-ssm-facts.sh",
    ["staging", `${service}/bucket`],
    { encoding: "utf8" },
  ).trim()
  if (!bucket || bucket === "NONE") throw new Error("Generation storage is unavailable")
  const directory = mkdtempSync(path.join(tmpdir(), "generation-document-"))
  try {
    try {
      aws([
        "s3api",
        "get-object",
        "--bucket",
        bucket,
        "--key",
        key,
        "--expected-bucket-owner",
        target.awsAccountId,
        path.join(directory, "document"),
      ])
    } catch (error) {
      if (String(error.stderr).includes("(NoSuchKey)")) return null
      throw error
    }
    throw new Error(
      `Deployment observation HTTP ${response.status}, but the stored document exists`,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
