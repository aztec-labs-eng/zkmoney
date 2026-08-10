import { readFileSync, writeFileSync } from "fs"
import { join, resolve } from "path"
import { fileURLToPath } from "url"
import { S3Client } from "@aws-sdk/client-s3"
import { CloudFrontClient } from "@aws-sdk/client-cloudfront"
import type { SSMClient } from "@aws-sdk/client-ssm"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"
import { type DeployTarget, loadTarget, resolveConfigServiceFacts } from "./facts.ts"
import { DEFAULT_PROFILES_DIR, loadProfileFile } from "./profiles.ts"
import { executePublish, planPublish } from "./publish.ts"
import { reconcileProfileFromLedger } from "./reconcile.ts"
import type { ConfigProfile, ProfileNetwork } from "./schema.ts"

/**
 * The target-level reconcile: resolve every input from the checked-in target metadata
 * (`targets/<target>.json` `config.profile`/`config.band`), the committed deployment ledger, and
 * the checkout's CONTRACT_SERVICE_VERSION, then project the ledger into the committed profile
 * document. `--plan` prints the change set, the default writes the profile file (a reviewable git
 * edit), `--publish` additionally pushes the document live — the only mode that touches AWS.
 *
 *   pnpm reconcile:target -- --target staging [--plan|--publish] [--slot <v>] [--band <b>]
 */

export const DEFAULT_LEDGER_PATH = resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../address-registry/deployed-contracts.json",
)

export interface ComposeOptions {
  target: DeployTarget
  slot?: string
  band?: string
  profilesDir?: string
  ledgerPath?: string
}

export interface ComposeResult {
  profilePath: string
  previous: ConfigProfile
  next: ConfigProfile
  changes: string[]
}

function leafChanges(previous: unknown, next: unknown, path = ""): string[] {
  if (JSON.stringify(previous) === JSON.stringify(next)) return []
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v)
  if (!isRecord(previous) || !isRecord(next)) {
    return [`${path}: ${JSON.stringify(previous)} → ${JSON.stringify(next)}`]
  }
  const out: string[] = []
  for (const key of [...new Set([...Object.keys(previous), ...Object.keys(next)])].sort()) {
    const at = path ? `${path}.${key}` : key
    if (!(key in next)) out.push(`- ${at}: ${JSON.stringify(previous[key])}`)
    else if (!(key in previous)) out.push(`+ ${at}: ${JSON.stringify(next[key])}`)
    else out.push(...leafChanges(previous[key], next[key], at))
  }
  return out
}

export function composeReconcile(options: ComposeOptions): ComposeResult {
  const { target } = options
  if (!target.config) {
    throw new Error(
      `target ${target.target} has no config defaults — add a "config": { "profile", "band" } section to targets/${target.target}.json`,
    )
  }
  const profilePath = join(options.profilesDir ?? DEFAULT_PROFILES_DIR, `${target.config.profile}.json`)
  const { profile } = loadProfileFile(profilePath)
  if (target.contracts?.network && target.contracts.network !== profile.network) {
    throw new Error(
      `target ${target.target} deploys to ${target.contracts.network} but profile ${profile.profileId} is ${profile.network}`,
    )
  }
  const ledgerPath = options.ledgerPath ?? DEFAULT_LEDGER_PATH
  const next = reconcileProfileFromLedger({
    profile,
    ledger: JSON.parse(readFileSync(ledgerPath, "utf8")),
    contractVersion: options.slot ?? CONTRACT_SERVICE_VERSION,
    network: profile.network as ProfileNetwork,
    bandId: options.band ?? target.config.band,
  })
  return { profilePath, previous: profile, next, changes: leafChanges(profile, next) }
}

export function writeProfile(result: ComposeResult): void {
  writeFileSync(result.profilePath, `${JSON.stringify(result.next, null, 2)}\n`)
}

export interface ComposeClients {
  ssm?: Pick<SSMClient, "send">
  s3?: Pick<S3Client, "send">
  cloudfront?: Pick<CloudFrontClient, "send">
}

export async function publishProfile(
  target: DeployTarget,
  profilePath: string,
  clients?: ComposeClients,
): Promise<string> {
  const facts = await resolveConfigServiceFacts(target, clients?.ssm)
  const plan = planPublish({ profilePath, bucket: facts.bucket, distributionId: facts.distributionId })
  const region = { region: target.awsRegion }
  await executePublish(plan, {
    s3: clients?.s3 ?? new S3Client(region),
    cloudfront: clients?.cloudfront ?? new CloudFrontClient(region),
  })
  return `published ${plan.profile.profileId} → s3://${plan.bucket}/${plan.key}, invalidated ${plan.invalidationPaths.join(", ")}`
}

function parseArgs(argv: string[]) {
  let target: string | undefined
  let slot: string | undefined
  let band: string | undefined
  let plan = false
  let publish = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (arg === "--target") target = argv[++i]
    else if (arg === "--slot") slot = argv[++i]
    else if (arg === "--band") band = argv[++i]
    else if (arg === "--plan") plan = true
    else if (arg === "--publish") publish = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!target) throw new Error("--target <name> is required")
  if (plan && publish) throw new Error("--plan and --publish are mutually exclusive")
  return { target, slot, band, plan, publish }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const target = loadTarget(args.target)
  const result = composeReconcile({ target, slot: args.slot, band: args.band })

  if (result.changes.length === 0) console.log("profile already matches the ledger — no changes")
  else for (const change of result.changes) console.log(change)

  if (args.plan) {
    console.log("plan only — nothing written")
    return
  }
  if (result.changes.length > 0) writeProfile(result)
  if (!args.publish) {
    if (result.changes.length > 0) {
      console.log(
        `${result.profilePath} updated — review, commit, then: deployctl config reconcile --target ${args.target} --publish`,
      )
    }
    return
  }
  console.log(await publishProfile(target, result.profilePath))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
