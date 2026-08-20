/**
 * Mainnet factory resolver CLI — the gate-time half of the fold described in mainnetFactory.ts.
 *
 * `--mode resolve` (the deploy preflight): fetches the previous published profile over the
 * deploy-role S3 channel, resolves find/adopt, validates on-chain, and atomically persists the
 * resolution to FACTORY_RESOLUTION_PATH. Idempotent against its own file — the contracts-deploy
 * prologue runs twice under `deployctl all deploy`, and a resolution whose identity (commit + run)
 * matches is reused, never re-derived. `--dry-run` prints and persists nothing.
 *
 * `--mode provision` (`deployctl factory provision`): the armed, provision-only fresh deploy.
 * Requires NEW_FACTORY_ARM to equal the exact phrase, refuses workflow reruns and any usable
 * previous factory, deploys, reports, and stops — adoption is a second, deliberate run.
 *
 * Env (resolve): CONFIG_STORE_BUCKET, CONFIG_PROFILE_ID, FACTORY_RESOLUTION_PATH,
 *   L1_RPC_URL_MAINNET (or L1_RPC_URL), optional PREVIOUS_PROFILE_ID (a generation roll names its
 *   predecessor explicitly — the store has no implicit one), optional ADOPT_FACTORY.
 * Env (provision): NEW_FACTORY_ARM, L1_PRIVATE_KEY, the resolve vars above for the
 *   previous-factory refusal; DRY_RUN defaults on — set DRY_RUN=0 to broadcast.
 */

import { mkdirSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { parseArgs } from "node:util"

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { createPublicClient, createWalletClient, http, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { mainnet } from "viem/chains"

import {
  FACTORY_ARM_PHRASE,
  extractPreviousFactory,
  provisionMainnetFactory,
  readFactoryResolution,
  resolveMainnetFactory,
  type FactoryResolution,
} from "../src/mainnetFactory.js"

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

/**
 * Previous profile from the store, over the deploy role — never the public CDN. null = no object.
 * A returned document must be the one asked for: a well-shaped document with a different
 * profileId or network could otherwise supply a different valid factory.
 */
async function fetchStoreProfile(bucket: string, profileId: string): Promise<unknown> {
  const s3 = new S3Client({})
  let doc: unknown
  try {
    const object = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: `profiles/${profileId}.json` }),
    )
    doc = JSON.parse(await object.Body!.transformToString())
  } catch (error) {
    if ((error as { name?: string }).name === "NoSuchKey") return null
    throw new Error(
      `cannot read s3://${bucket}/profiles/${profileId}.json — a transient store error must ` +
        `fail the gate, not route to another leg (${(error as Error).message})`,
    )
  }
  const identity = doc as { profileId?: unknown; network?: unknown } | null
  if (identity?.profileId !== profileId || identity?.network !== "mainnet") {
    throw new Error(
      `store document identity mismatch for ${profileId}: it declares ` +
        `profileId=${String(identity?.profileId)} network=${String(identity?.network)}`,
    )
  }
  return doc
}

function l1Client(overrideUrl?: string) {
  const url = overrideUrl || process.env.L1_RPC_URL_MAINNET || process.env.L1_RPC_URL
  if (!url) throw new Error("L1_RPC_URL_MAINNET (or L1_RPC_URL) is required")
  return createPublicClient({ chain: mainnet, transport: http(url) })
}

export async function runResolve(
  dryRun: boolean,
  opts: { l1RpcUrl?: string } = {},
): Promise<FactoryResolution> {
  const bucket = required("CONFIG_STORE_BUCKET")
  const profileId = required("CONFIG_PROFILE_ID")
  const consultedProfileId = process.env.PREVIOUS_PROFILE_ID || profileId
  const sourceCommit = process.env.DEPLOY_SOURCE_COMMIT || undefined
  const runId = process.env.GITHUB_RUN_ID || undefined
  const resolutionPath = dryRun ? undefined : required("FACTORY_RESOLUTION_PATH")

  // Reuse only within one identified CI run (the contracts-deploy prologue runs twice under
  // `deployctl all deploy`) — a direct run has no run id and always re-resolves, so stale local
  // state can never decide a deploy.
  if (resolutionPath && runId && existsSync(resolutionPath)) {
    try {
      const raw = readFileSync(resolutionPath, "utf8")
      if ((JSON.parse(raw) as { runId?: string }).runId === runId) {
        const existing = readFactoryResolution(raw, { sourceCommit, runId, profileId })
        console.log(
          `mainnet account factory (ClaimFPC binds this immutably): ${existing.address} ` +
            `[${existing.leg}, reused]`,
        )
        return existing
      }
    } catch {
      // Stale or foreign resolution: fall through and overwrite with a fresh one.
    }
  }

  const resolved = await resolveMainnetFactory({
    previousProfile: await fetchStoreProfile(bucket, consultedProfileId),
    profileId,
    adoptAddress: process.env.ADOPT_FACTORY || undefined,
    armPhrase: process.env.NEW_FACTORY_ARM || undefined,
    client: l1Client(opts.l1RpcUrl),
  })
  const persisted: FactoryResolution = {
    ...resolved,
    ...(consultedProfileId !== profileId ? { previousProfileId: consultedProfileId } : {}),
    sourceCommit,
    runId,
  }
  console.log(
    `mainnet account factory (ClaimFPC binds this immutably): ${persisted.address} [${persisted.leg}]`,
  )

  if (resolutionPath) {
    mkdirSync(dirname(resolutionPath), { recursive: true })
    const tmp = `${resolutionPath}.tmp`
    writeFileSync(tmp, `${JSON.stringify(persisted, null, 2)}\n`)
    renameSync(tmp, resolutionPath)
  }
  return persisted
}

export async function runProvision(): Promise<void> {
  const arm = process.env.NEW_FACTORY_ARM
  if (arm !== FACTORY_ARM_PHRASE) {
    throw new Error(`factory provisioning requires NEW_FACTORY_ARM to equal "${FACTORY_ARM_PHRASE}"`)
  }
  const attempt = process.env.GITHUB_RUN_ATTEMPT
  if (attempt !== undefined && attempt !== "1") {
    throw new Error(
      "refusing a workflow re-run: a rerun replays the arming confirmation and would deploy a " +
        "second factory — dispatch a fresh run instead",
    )
  }
  if (process.env.ADOPT_FACTORY) {
    throw new Error("adopt and arming inputs together are contradictory — pass exactly one")
  }
  if (process.env.PREVIOUS_PROFILE_ID) {
    throw new Error(
      "PREVIOUS_PROFILE_ID is a deploy-resolve input — provisioning always inspects the " +
        "deployment's own profile, so an alternate document cannot bypass a usable factory",
    )
  }

  // A usable previous factory makes a fresh deploy a supersession, which starts by removing the
  // old value deliberately — never by arming past it. extractPreviousFactory fails closed on a
  // document it cannot interpret; malformed is never treated as absent.
  const previous = await fetchStoreProfile(
    required("CONFIG_STORE_BUCKET"),
    required("CONFIG_PROFILE_ID"),
  )
  if (extractPreviousFactory(previous) !== null) {
    throw new Error(
      "the previous profile already carries a factory — provisioning another would derive a " +
        "different address for every bootstrap key; supersede deliberately or adopt the existing one",
    )
  }

  const client = l1Client()
  const deployer = privateKeyToAccount(required("L1_PRIVATE_KEY") as Hex)
  const wallet = createWalletClient({ account: deployer, chain: mainnet, transport: http(
    process.env.L1_RPC_URL_MAINNET || process.env.L1_RPC_URL,
  ) })
  const factory = await provisionMainnetFactory({
    client,
    wallet: {
      deployContract: (args) => wallet.deployContract({ ...args, account: deployer, chain: mainnet }),
    },
    deployer,
    dryRun: process.env.DRY_RUN !== "0",
  })
  if (factory) {
    console.log(
      `provisioned ${factory} — adopt it on the next deploy (ADOPT_FACTORY) after verifying; ` +
        "a new factory forces a CLAIM_FPC_SALT bump",
    )
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      mode: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  })
  if (values.mode === "resolve") {
    await runResolve(values["dry-run"] ?? false)
    return
  }
  if (values.mode === "provision") return runProvision()
  throw new Error(`--mode must be resolve or provision (got ${values.mode ?? "nothing"})`)
}

// Importable by the direct deploy CLI (scripts/deploy.ts), which runs the same resolver
// in-process — only run main() when invoked as a script.
if (process.argv[1]?.endsWith("resolveMainnetFactory.ts")) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
