/**
 * deploy-erc4337-stack — operator tool: deploy the Obsidion-owned ERC-4337 sponsor stack
 * (OxideAccountFactory + OxidePaymaster) that account-service runs against.
 *
 * On mainnet oxide does not deploy the paymaster/factory — they are ours. The paymaster is
 * constructed with our sponsor-signer as `_signer` (immutable) and our bundler EOA as
 * `_firstAllowedBundler`, so the signer-match and bundler-allowlist startup preflights pass on
 * first boot. EntryPoint stays the canonical v0.8 address (src/clients.ts ENTRYPOINT), never
 * redeployed.
 *
 * The deploy is NOT atomic — `deployContract` broadcasts-and-waits per contract, so the factory
 * lands before the paymaster. Each address is printed and persisted to .env the instant it lands,
 * so a paymaster-deploy failure leaves the factory recorded and a `--resume` re-run reuses it.
 *
 * Config comes from account-service/.env:
 *   OXIDE_ACCOUNT_L1_RPC_URL, OXIDE_ACCOUNT_CHAIN_ID
 *   OXIDE_ACCOUNT_DEPLOYER_KMS_KEY_ARN   — deployer (signs the deploys). Mainnet requires KMS.
 *   OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY   — raw deployer alternative; CLI-prefixed, refused on mainnet.
 *   OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN | _PRIVATE_KEY — the sponsor signer baked into _signer.
 *   OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN    | _PRIVATE_KEY       — the bundler baked into _firstAllowedBundler.
 *   OXIDE_ACCOUNT_FACTORY / OXIDE_ACCOUNT_PAYMASTER          — refuse-if-seeded targets (bypass with --force).
 *
 *   tsx scripts/deploy-erc4337-stack.ts [--plan] [--force] [--resume]
 *     --plan    zero-broadcast dry-run: print the deployer nonce + predicted CREATE addresses, send nothing.
 *     --force   overwrite a seeded live factory/paymaster (the staging cutover replaces oxide's addresses).
 *     --resume  reuse a seeded OXIDE_ACCOUNT_FACTORY that already has code (recover a paymaster-only failure).
 */

import { readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { config as loadEnv } from "dotenv"
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  createWalletClient,
  getAddress,
  getContractAddress,
  http,
  zeroAddress,
} from "viem"
import { EntryPointAbi, deployOxideAccountFactory, deployOxidePaymaster } from "@oxide/l1-contracts"

import { ENTRYPOINT, chainFor, createL1PublicClient } from "../src/clients.js"
import { OperatorSigner } from "../src/signers/OperatorSigner.js"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ENV_PATH = resolve(SCRIPT_DIR, "../.env")
loadEnv({ path: ENV_PATH })

const PLAN_NONCE_KEY = "OXIDE_ACCOUNT_DEPLOY_PLAN_NONCE"

function reqEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required (set it in account-service/.env)`)
  return v
}

function optionalKey(name: string): Hex | undefined {
  const v = process.env[name]
  if (!v) return undefined
  if (!/^0x[0-9a-fA-F]{64}$/.test(v))
    throw new Error(`${name} must be a 0x-prefixed 32-byte private key`)
  return v as Hex
}

/** The address of the KMS-or-raw signer for a role, derived once (GetPublicKey, no signing). */
async function operatorAddress(label: string, kmsEnv: string, keyEnv: string): Promise<Address> {
  const signer = await OperatorSigner.fromKeyMaterial({
    label,
    kmsKeyArn: process.env[kmsEnv],
    privateKey: optionalKey(keyEnv),
  })
  return signer.address
}

/**
 * The deployer signer. Mainnet (chainId 1) refuses a raw key — a routine hot key must never own a
 * funded paymaster (R11). Off-mainnet a CLI-prefixed raw key is allowed for local/testnet deploys.
 */
export async function resolveDeployer(opts: {
  chainId: bigint
  kmsKeyArn?: string
  privateKey?: Hex
}): Promise<OperatorSigner> {
  if (opts.privateKey && !opts.kmsKeyArn && opts.chainId === 1n) {
    throw new Error(
      "refusing a raw deployer key on mainnet (chainId 1) — set OXIDE_ACCOUNT_DEPLOYER_KMS_KEY_ARN " +
        "so the deploy is KMS-signed",
    )
  }
  return OperatorSigner.fromKeyMaterial({
    label: "deployer",
    kmsKeyArn: opts.kmsKeyArn,
    privateKey: opts.privateKey,
  })
}

export interface DeployPlan {
  deployerNonce: number
  predictedFactory: Address
  predictedPaymaster: Address
}

/** Predict the two CREATE addresses from the deployer's pending nonce (no broadcast). */
export async function planDeploy(
  publicClient: PublicClient,
  deployer: Address,
): Promise<DeployPlan> {
  const nonce = await publicClient.getTransactionCount({ address: deployer, blockTag: "pending" })
  return {
    deployerNonce: nonce,
    predictedFactory: getContractAddress({ from: deployer, nonce: BigInt(nonce) }),
    predictedPaymaster: getContractAddress({ from: deployer, nonce: BigInt(nonce + 1) }),
  }
}

/**
 * Preflight the EntryPoint before broadcasting the factory. `BasePaymaster`'s constructor runs
 * `_validateEntryPointInterface` (ERC-165 supportsInterface on `type(IEntryPoint).interfaceId`), so
 * a non-empty-but-wrong address reverts the paymaster deploy AFTER the factory is already broadcast.
 * Reconstructing that interfaceId in TS is fragile (an XOR of the whole IEntryPoint selector set; a
 * wrong constant would false-reject a correct EntryPoint), so this uses an equivalent behavioral
 * probe: `getDepositInfo` is an IStakeManager view every real EntryPoint answers and a non-EntryPoint
 * contract reverts/decodes wrong.
 */
export async function assertEntryPointReady(
  publicClient: PublicClient,
  entryPoint: Address,
): Promise<void> {
  const code = await publicClient.getCode({ address: entryPoint })
  if (!code || code === "0x") {
    throw new Error(
      `no contract at EntryPoint ${entryPoint} — the canonical v0.8 EntryPoint must be deployed`,
    )
  }
  try {
    await publicClient.readContract({
      address: entryPoint,
      abi: EntryPointAbi,
      functionName: "getDepositInfo",
      args: [zeroAddress],
    } as any)
  } catch (err) {
    throw new Error(
      `${entryPoint} is not an ERC-4337 EntryPoint (getDepositInfo reverted) — refusing to deploy the ` +
        `paymaster against it: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

/** Refuse to redeploy over a seeded live contract unless the caller opted in (--force / --resume). */
export async function assertNotSeeded(
  publicClient: PublicClient,
  addrs: { factory?: Address; paymaster?: Address },
  bypass: boolean,
): Promise<void> {
  if (bypass) return
  for (const [label, addr] of [
    ["OXIDE_ACCOUNT_FACTORY", addrs.factory],
    ["OXIDE_ACCOUNT_PAYMASTER", addrs.paymaster],
  ] as const) {
    if (!addr) continue
    const code = await publicClient.getCode({ address: addr })
    if (code && code !== "0x") {
      throw new Error(
        `${label} ${addr} already has code — refusing to redeploy. Pass --force to overwrite (staging ` +
          `cutover) or --resume to reuse a factory from a partial deploy.`,
      )
    }
  }
}

export interface DeployStackParams {
  publicClient: PublicClient
  walletClient: WalletClient
  entryPoint: Address
  signer: Address
  bundler: Address
  /** Reuse this factory if it already has code (resume a paymaster-only failure) instead of redeploying. */
  existingFactory?: Address
  /** Called the instant the factory lands so the caller can persist it before the paymaster deploy. */
  onFactoryDeployed?: (factory: Address) => void
}

/** Deploy the factory (or reuse an existing one) then the paymaster (ENTRYPOINT, signer, bundler). */
export async function deployStack(
  p: DeployStackParams,
): Promise<{ factory: Address; paymaster: Address }> {
  let factory = p.existingFactory
  if (factory) {
    const code = await p.publicClient.getCode({ address: factory })
    if (!code || code === "0x") factory = undefined
  }
  if (!factory) {
    factory = await deployOxideAccountFactory(p.walletClient, p.publicClient)
    p.onFactoryDeployed?.(factory)
  }
  const paymaster = await deployOxidePaymaster(
    p.walletClient,
    p.publicClient,
    p.entryPoint,
    p.signer,
    p.bundler,
  )
  return { factory, paymaster }
}

// ─── .env persistence (main only; tests call the exported functions directly) ─────────────────

function upsertEnv(key: string, value: string): void {
  const line = `${key}=${value}`
  let env = ""
  try {
    env = readFileSync(ENV_PATH, "utf8")
  } catch {
    // no .env yet — start one
  }
  const re = new RegExp(`^${key}=.*$`, "m")
  const next = re.test(env) ? env.replace(re, line) : `${env.trimEnd()}\n${line}\n`
  writeFileSync(ENV_PATH, next.startsWith("\n") ? next.slice(1) : next)
}

function seededAddress(name: string): Address | undefined {
  const v = process.env[name]
  if (!v || v === zeroAddress) return undefined
  return getAddress(v)
}

async function main() {
  const plan = process.argv.includes("--plan")
  const resume = process.argv.includes("--resume")
  const force = resume || process.argv.includes("--force")

  const rpcUrl = reqEnv("OXIDE_ACCOUNT_L1_RPC_URL")
  const chainId = BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "11155111")
  const publicClient = createL1PublicClient(rpcUrl, chainId)

  const deployer = await resolveDeployer({
    chainId,
    kmsKeyArn: process.env.OXIDE_ACCOUNT_DEPLOYER_KMS_KEY_ARN,
    privateKey: optionalKey("OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY"),
  })
  const signer = await operatorAddress(
    "paymaster-signer",
    "OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN",
    "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
  )
  const bundler = await operatorAddress(
    "bundler",
    "OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN",
    "OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY",
  )

  console.log(`chain             ${chainId}`)
  console.log(`deployer          ${deployer.address}`)
  console.log(`paymaster signer  ${signer}`)
  console.log(`bundler           ${bundler}`)
  console.log(`entrypoint        ${ENTRYPOINT}`)

  const predicted = await planDeploy(publicClient, deployer.address)
  console.log(`deployer nonce    ${predicted.deployerNonce}`)
  console.log(`predicted factory   ${predicted.predictedFactory}`)
  console.log(`predicted paymaster ${predicted.predictedPaymaster}`)

  if (plan) {
    upsertEnv(PLAN_NONCE_KEY, String(predicted.deployerNonce))
    console.log("\n[--plan] zero-broadcast dry-run — nothing sent.")
    return
  }

  const priorNonce = process.env[PLAN_NONCE_KEY]
  if (priorNonce !== undefined && Number(priorNonce) !== predicted.deployerNonce) {
    console.warn(
      `\n⚠ deployer nonce changed since --plan (${priorNonce} → ${predicted.deployerNonce}); the ` +
        "predicted addresses above supersede the earlier plan.",
    )
  }

  await assertEntryPointReady(publicClient, ENTRYPOINT)

  const seededFactory = seededAddress("OXIDE_ACCOUNT_FACTORY")
  const seededPaymaster = seededAddress("OXIDE_ACCOUNT_PAYMASTER")
  await assertNotSeeded(publicClient, { factory: seededFactory, paymaster: seededPaymaster }, force)

  const walletClient = createWalletClient({
    account: deployer.localAccount,
    chain: chainFor(chainId),
    transport: http(rpcUrl),
  })

  const result = await deployStack({
    publicClient,
    walletClient,
    entryPoint: ENTRYPOINT,
    signer,
    bundler,
    existingFactory: resume ? seededFactory : undefined,
    onFactoryDeployed: (factory) => {
      console.log(`factory           ${factory}`)
      upsertEnv("OXIDE_ACCOUNT_FACTORY", factory)
    },
  })
  upsertEnv("OXIDE_ACCOUNT_PAYMASTER", result.paymaster)
  console.log(`paymaster         ${result.paymaster}`)
  console.log(`\n${JSON.stringify({ factory: result.factory, paymaster: result.paymaster })}`)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error(`\ndeploy-erc4337-stack failed: ${err?.message ?? err}`)
    process.exit(1)
  })
}
