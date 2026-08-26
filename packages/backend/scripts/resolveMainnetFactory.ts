/**
 * Mainnet factory resolver CLI — the gate-time half of the fold described in mainnetFactory.ts.
 * `--mode resolve` (the deploy preflight): fetches the previous published profile over the
 * deploy-role S3 channel, resolves find/adopt, validates on-chain, and atomically persists the
 * resolution to FACTORY_RESOLUTION_PATH. Idempotent against its own file — the contracts-deploy
 * prologue runs twice under `deployctl all deploy`, and a resolution whose identity (commit + run)
 * matches is reused, never re-derived. `--dry-run` prints and persists nothing.
 *
 * `--mode provision` (`deployctl factory provision`): the armed, provision-only fresh deploy.
 * Requires NEW_FACTORY_ARM to equal the exact phrase, refuses workflow reruns and any usable
 * previous factory, deploys, reports, and stops — adoption is a second, deliberate run.
 */

import { mkdirSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { parseArgs } from "node:util"

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { Network } from "@obsidion/core/constants"
import { createPublicClient, createWalletClient, http, type Chain, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry, mainnet, sepolia } from "viem/chains"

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

/** Exhaustive over the union, so a future address-bearing kind fails to compile rather than silently print undefined. */
function describe(resolution: FactoryResolution): string {
  switch (resolution.kind) {
    case "resolved":
    case "created":
      return `${resolution.address} (${resolution.kind}; ClaimFPC binds this immutably)`
    case "none":
      return "none found — the deploy will read the configured ClaimFPC, or fail if there is none"
  }
}

/**
 * Previous profile from the store, over the deploy role — never the public CDN. null = no object.
 * A returned document must be the one asked for: a well-shaped document with a different
 * profileId or network could otherwise supply a different valid factory.
 */
async function fetchStoreProfile(
  bucket: string,
  profileId: string,
  network: Network,
): Promise<unknown> {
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
  if (identity?.profileId !== profileId || identity?.network !== network) {
    throw new Error(
      `store document identity mismatch for ${profileId}: it declares ` +
        `profileId=${String(identity?.profileId)} network=${String(identity?.network)}`,
    )
  }
  return doc
}

/** viem asserts the client's chain against the RPC, so this must track the tier, not a literal. */
const CHAIN_BY_NETWORK: Record<Network, Chain> = {
  [Network.SANDBOX]: foundry,
  [Network.TESTNET]: sepolia,
  [Network.MAINNET]: mainnet,
}

function l1Client(network: Network, overrideUrl?: string) {
  const url = overrideUrl || l1RpcUrlFromEnv(network)
  if (!url) throw new Error(`an L1 RPC URL is required to resolve the ${network} factory`)
  return createPublicClient({ chain: CHAIN_BY_NETWORK[network], transport: http(url) })
}

function l1RpcUrlFromEnv(network: Network): string | undefined {
  if (network === Network.MAINNET) return process.env.L1_RPC_URL_MAINNET || process.env.L1_RPC_URL
  if (network === Network.TESTNET) return process.env.L1_RPC_URL_TESTNET || process.env.L1_RPC_URL
  return process.env.L1_RPC_URL
}

export async function runResolve(
  dryRun: boolean,
  opts: { network: Network; l1RpcUrl?: string },
): Promise<FactoryResolution> {
  const { network } = opts
  const profileId = required("CONFIG_PROFILE_ID")
  const consultedProfileId = process.env.PREVIOUS_PROFILE_ID || profileId
  const sourceCommit = process.env.DEPLOY_SOURCE_COMMIT || undefined
  const runId = process.env.GITHUB_RUN_ID || undefined
  const resolutionPath = dryRun ? undefined : required("FACTORY_RESOLUTION_PATH")

  // The path is private to one invocation, so a file that is here belongs to this run. Reuse is
  // exact within it and structurally impossible across runs — no identity gate needed.
  if (resolutionPath && existsSync(resolutionPath)) {
    const raw = readFileSync(resolutionPath, "utf8")
    const existing = readFactoryResolution(raw, { network, sourceCommit, runId, profileId })
    console.log(`${network} account factory: ${describe(existing)} [reused]`)
    return existing
  }

  // A tier with no configured store has no previous profile to consult — an explicit absence, not
  // an inference from missing config.
  const bucket = process.env.CONFIG_STORE_BUCKET
  const previousProfile = bucket ? await fetchStoreProfile(bucket, consultedProfileId, network) : null

  const resolved = await resolveMainnetFactory({
    previousProfile,
    profileId,
    adoptAddress: process.env.ADOPT_FACTORY || undefined,
    armPhrase: process.env.NEW_FACTORY_ARM || undefined,
    client: l1Client(network, opts.l1RpcUrl),
    network,
  })
  const persisted: FactoryResolution = {
    ...resolved,
    ...(consultedProfileId !== profileId ? { previousProfileId: consultedProfileId } : {}),
    sourceCommit,
    runId,
  }
  console.log(`${network} account factory: ${describe(persisted)}`)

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
  const network = Network.MAINNET
  const previous = await fetchStoreProfile(
    required("CONFIG_STORE_BUCKET"),
    required("CONFIG_PROFILE_ID"),
    network,
  )
  if (extractPreviousFactory(previous) !== null) {
    throw new Error(
      "the previous profile already carries a factory — provisioning another would derive a " +
        "different address for every bootstrap key; supersede deliberately or adopt the existing one",
    )
  }

  const chain = CHAIN_BY_NETWORK[network]
  const client = l1Client(network)
  const deployer = privateKeyToAccount(required("L1_PRIVATE_KEY") as Hex)
  const wallet = createWalletClient({ account: deployer, chain, transport: http(l1RpcUrlFromEnv(network)) })
  const factory = await provisionMainnetFactory({
    client,
    wallet: {
      deployContract: (args) => wallet.deployContract({ ...args, account: deployer, chain }),
    },
    deployer,
    dryRun: process.env.DRY_RUN !== "0",
    network,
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
      network: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  })
  if (values.mode === "resolve") {
    const network = values.network as Network | undefined
    if (!network || !Object.values(Network).includes(network)) {
      throw new Error(`--network must be one of ${Object.values(Network).join(", ")}`)
    }
    await runResolve(values["dry-run"] ?? false, { network })
    return
  }
  if (values.mode === "provision") return runProvision()
  throw new Error(`--mode must be resolve or provision (got ${values.mode ?? "nothing"})`)
}

if (process.argv[1]?.endsWith("resolveMainnetFactory.ts")) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
