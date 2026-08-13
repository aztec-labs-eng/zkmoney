import { execFileSync } from "child_process"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { loadEnv } from "./envs.ts"
import { ConcurrentProfileWrite, ProfileStore } from "./profileStore.ts"
import { promoteVersion } from "./promote.ts"
import { DEFAULT_KEEP_VERSIONS, reconcileProfile } from "./reconcile.ts"
import { ReleaseStore } from "./releaseRecords.ts"

/**
 * The two operations on a published profile.
 *
 *   reconcile   turn one complete release into a new version. Publishes it; never moves canonical.
 *   promote     move canonical to a version that is already published. The cutover.
 *
 * Store locations arrive as flags: the facts bus is plain SSM strings, so the caller resolves them
 * with `.github/scripts/read-ssm-facts.sh` and this process never needs SSM credentials.
 */

const MAX_WRITE_ATTEMPTS = 3

interface Args {
  command: "reconcile" | "promote"
  env: string
  bucket: string
  distribution?: string
  table?: string
  sourceCommit?: string
  version?: string
  plan: boolean
  keep: number
}

function parseArgs(argv: string[]): Args {
  const command = argv.find((arg) => arg !== "--")
  if (command !== "reconcile" && command !== "promote") {
    throw new Error("config command required: reconcile | promote")
  }
  let env: string | undefined
  let bucket: string | undefined
  let distribution: string | undefined
  let table: string | undefined
  let sourceCommit: string | undefined
  let version: string | undefined
  let plan = false
  let keep = DEFAULT_KEEP_VERSIONS
  for (let i = argv.indexOf(command) + 1; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    else if (arg === "--env") env = argv[++i]
    else if (arg === "--bucket") bucket = argv[++i]
    else if (arg === "--distribution") distribution = argv[++i]
    else if (arg === "--table") table = argv[++i]
    else if (arg === "--source-commit") sourceCommit = argv[++i]
    else if (arg === "--version") version = argv[++i]
    else if (arg === "--plan") plan = true
    else if (arg === "--keep") keep = Number(argv[++i])
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!env) throw new Error("--env <name> is required")
  if (!bucket) throw new Error("--bucket <name> is required")
  if (!Number.isInteger(keep) || keep < 1) throw new Error("--keep must be a positive integer")
  if (command === "reconcile" && !table) throw new Error("reconcile needs --table")
  if (command === "promote" && !version) throw new Error("promote needs --version")
  return { command, env, bucket, distribution, table, sourceCommit, version, plan, keep }
}

function headSha(explicit?: string): string {
  return explicit ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const env = loadEnv(args.env)
  if (!env.profile) throw new Error(`environment ${env.env} has no config profile`)

  const profiles = ProfileStore.aws(args.bucket, env.awsRegion, args.distribution)
  const release =
    args.command === "reconcile"
      ? await (async () => {
          const sourceCommit = headSha(args.sourceCommit)
          const found = await ReleaseStore.aws(args.table!, env.awsRegion).get(sourceCommit)
          if (!found) throw new Error(`no release recorded for ${sourceCommit} in ${args.table}`)
          return found
        })()
      : undefined

  /**
   * Read-compose-write, once per attempt: a 412 means the document moved, so the composition is redone
   * against what is actually there rather than retried blindly.
   */
  async function attemptWrite(
    compose: (profile: Awaited<ReturnType<typeof profiles.read>>["profile"]) => {
      profile: Parameters<typeof profiles.write>[0]
      unchanged: boolean
      plan: unknown
      done: string
    },
  ): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const stored = await profiles.read(env.profile!)
      const result = compose(stored.profile)
      if (result.unchanged) {
        console.log(result.done)
        return
      }
      if (args.plan) {
        console.log(JSON.stringify(result.plan, null, 2))
        return
      }
      try {
        await profiles.write(result.profile, stored.etag)
      } catch (error) {
        if (error instanceof ConcurrentProfileWrite && attempt < MAX_WRITE_ATTEMPTS) continue
        throw error
      }
      console.log(result.done)
      return
    }
  }

  if (release) {
    await attemptWrite((profile) => {
      const result = reconcileProfile({ profile, release, keep: args.keep })
      const retired = result.retired.length > 0 ? `, retired ${result.retired.join(", ")}` : ""
      return {
        profile: result.profile,
        unchanged: result.action === "unchanged",
        plan: {
          profile: env.profile,
          versionId: result.versionId,
          digest: result.digest,
          retired: result.retired,
          canonical: result.profile.canonical,
          version: result.profile.versions[result.versionId],
        },
        done:
          result.action === "unchanged"
            ? `${env.profile}: ${release.sourceCommit} is already published as ${result.versionId}`
            : `${env.profile}: published ${result.versionId} from ${release.sourceCommit} ` +
              `(canonical stays ${result.profile.canonical})${retired}`,
      }
    })
    return
  }

  await attemptWrite((profile) => {
    const result = promoteVersion({ profile, version: args.version!, keep: args.keep })
    const retired = result.retired.length > 0 ? `, retired ${result.retired.join(", ")}` : ""
    return {
      profile: result.profile,
      unchanged: result.action === "unchanged",
      plan: {
        profile: env.profile,
        canonical: { from: result.from, to: result.to },
        retired: result.retired,
      },
      done:
        result.action === "unchanged"
          ? `${env.profile}: canonical is already ${result.to}`
          : `${env.profile}: canonical ${result.from} → ${result.to}${retired}`,
    }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
