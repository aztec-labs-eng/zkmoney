import { createHash } from "crypto"
import { readFileSync } from "fs"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { parseArtifactManifest } from "@obsidion/config-client"

const GENERATION = /^[a-z0-9][a-z0-9-]*$/

export interface ArtifactMigrationItem {
  sha256: string
  sourceKey: string
  targetKey: string
}

export function planLegacyArtifactMigration(
  manifestPaths: string[],
  generation: string,
): ArtifactMigrationItem[] {
  if (!GENERATION.test(generation)) throw new Error(`invalid generation: ${generation}`)
  const shas = new Set<string>()
  for (const path of manifestPaths) {
    const manifest = parseArtifactManifest(JSON.parse(readFileSync(path, "utf8")))
    for (const entry of Object.values(manifest.classes)) shas.add(entry.artifact.sha256)
  }
  return [...shas].sort().map((sha256) => ({
    sha256,
    sourceKey: `artifacts/${sha256}.json`,
    targetKey: `artifacts/${generation}/${sha256}.json`,
  }))
}

const isPreconditionFailed = (error: unknown) =>
  (error as { name?: string; $metadata?: { httpStatusCode?: number } }).name ===
    "PreconditionFailed" ||
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412

const digest = (body: string) => createHash("sha256").update(body).digest("hex")

export async function executeLegacyArtifactMigration(
  items: ArtifactMigrationItem[],
  bucket: string,
  s3: Pick<S3Client, "send">,
): Promise<void> {
  for (const item of items) {
    const source = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: item.sourceKey }) as Parameters<
        S3Client["send"]
      >[0],
    )
    const body = await (
      source as { Body?: { transformToString(): Promise<string> } }
    ).Body?.transformToString()
    if (body === undefined || digest(body) !== item.sha256) {
      throw new Error(`s3://${bucket}/${item.sourceKey} is missing or differs from ${item.sha256}`)
    }
    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: item.targetKey,
          Body: body,
          ContentType: "application/json",
          CacheControl: "public, max-age=31536000, immutable",
          IfNoneMatch: "*",
        }) as Parameters<S3Client["send"]>[0],
      )
    } catch (error) {
      if (!isPreconditionFailed(error)) throw error
      const existing = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: item.targetKey }) as Parameters<
          S3Client["send"]
        >[0],
      )
      const targetBody = await (
        existing as { Body?: { transformToString(): Promise<string> } }
      ).Body?.transformToString()
      if (targetBody !== body) {
        throw new Error(`s3://${bucket}/${item.targetKey} exists with different content`)
      }
    }
  }
}

interface CliArgs {
  bucket: string
  generation: string
  manifestPaths: string[]
  dryRun: boolean
}

function parseArgs(argv: string[]): CliArgs {
  let bucket = process.env.CONFIG_SERVICE_BUCKET
  let generation = process.env.MANIFEST_AZTEC_VERSION
  const manifestPaths: string[] = []
  let dryRun = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--") continue
    if (arg === "--bucket") bucket = argv[++index]
    else if (arg === "--generation") generation = argv[++index]
    else if (arg === "--artifact-manifest") manifestPaths.push(argv[++index])
    else if (arg === "--dry-run") dryRun = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!bucket) throw new Error("--bucket (or CONFIG_SERVICE_BUCKET) is required")
  if (!generation) throw new Error("--generation (or MANIFEST_AZTEC_VERSION) is required")
  if (manifestPaths.length === 0) throw new Error("at least one --artifact-manifest is required")
  return { bucket, generation, manifestPaths, dryRun }
}

async function main() {
  const { bucket, generation, manifestPaths, dryRun } = parseArgs(process.argv.slice(2))
  const items = planLegacyArtifactMigration(manifestPaths, generation)
  if (dryRun) {
    console.log(JSON.stringify({ bucket, generation, items }, null, 2))
    return
  }
  await executeLegacyArtifactMigration(items, bucket, new S3Client({}))
  for (const item of items) console.log(`migrated s3://${bucket}/${item.targetKey}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
