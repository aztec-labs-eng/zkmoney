import { execFileSync } from "child_process"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { loadEnv } from "./envs.ts"
import { ConcurrentProfileWrite, ProfileStore } from "./profileStore.ts"
import { DEFAULT_KEEP_VERSIONS, reconcileProfile } from "./reconcile.ts"
import { ReleaseStore } from "./releaseRecords.ts"

/**
 * Store locations arrive as flags: the facts bus is plain SSM strings, so the caller resolves them
 * with `.github/scripts/read-ssm-facts.sh` and this process never needs SSM credentials.
 *
 *   reconcile --env staging --table <t> --bucket <b> [--distribution <id>] [--source-commit <sha>]
 *             [--plan] [--keep <n>]
 */

const MAX_WRITE_ATTEMPTS = 3

interface Args {
  env: string
  table: string
  bucket: string
  distribution?: string
  sourceCommit?: string
  plan: boolean
  keep: number
}

function parseArgs(argv: string[]): Args {
  let env: string | undefined
  let table: string | undefined
  let bucket: string | undefined
  let distribution: string | undefined
  let sourceCommit: string | undefined
  let plan = false
  let keep = DEFAULT_KEEP_VERSIONS
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    else if (arg === "--env") env = argv[++i]
    else if (arg === "--table") table = argv[++i]
    else if (arg === "--bucket") bucket = argv[++i]
    else if (arg === "--distribution") distribution = argv[++i]
    else if (arg === "--source-commit") sourceCommit = argv[++i]
    else if (arg === "--plan") plan = true
    else if (arg === "--keep") keep = Number(argv[++i])
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!env) throw new Error("--env <name> is required")
  if (!table) throw new Error("--table <name> is required")
  if (!bucket) throw new Error("--bucket <name> is required")
  if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep must be a positive integer")
  return { env, table, bucket, distribution, sourceCommit, plan, keep }
}

function headSha(explicit?: string): string {
  return explicit ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const env = loadEnv(args.env)
  if (!env.profile) throw new Error(`environment ${env.env} has no config profile`)
  const sourceCommit = headSha(args.sourceCommit)

  const releases = ReleaseStore.aws(args.table, env.awsRegion)
  const release = await releases.get(sourceCommit)
  if (!release) throw new Error(`no release recorded for ${sourceCommit} in ${args.table}`)

  const profiles = ProfileStore.aws(args.bucket, env.awsRegion, args.distribution)

  // Read-compose-write, once per attempt: a 412 means the document moved, so the composition has to
  // be redone against what is actually there rather than retried blindly.
  for (let attempt = 1; ; attempt++) {
    const stored = await profiles.read(env.profile)
    const result = reconcileProfile({ profile: stored.profile, release, keep: args.keep })

    if (result.action === "unchanged") {
      console.log(`${env.profile}: ${sourceCommit} is already published as ${result.versionId}`)
      return
    }
    if (args.plan) {
      console.log(
        JSON.stringify(
          {
            profile: env.profile,
            versionId: result.versionId,
            digest: result.digest,
            retired: result.retired,
            canonical: result.profile.canonical,
            version: result.profile.versions[result.versionId],
          },
          null,
          2,
        ),
      )
      return
    }
    try {
      await profiles.write(result.profile, stored.etag)
    } catch (error) {
      if (error instanceof ConcurrentProfileWrite && attempt < MAX_WRITE_ATTEMPTS) continue
      throw error
    }
    console.log(
      `${env.profile}: published ${result.versionId} from ${sourceCommit} (canonical stays ${result.profile.canonical})` +
        (result.retired.length > 0 ? `, retired ${result.retired.join(", ")}` : ""),
    )
    return
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
