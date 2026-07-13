/**
 * verify-bootstrap — operator tool: assert every account-service startup precondition off-chain, as a
 * read-only pass/fail table with a non-zero exit on any failure. Usable both as a pre-fund / pre-cutover
 * gate (skip the funding thresholds with --skip-funding) and a pre-go-live gate.
 *
 * Reuses the same probes the service runs at boot (src/preflight.ts), so a mis-seed surfaces here
 * identically to the service preflight. No writes, no signing.
 *
 * Checks:
 *   p256                 EIP-7951 / RIP-7212 verify precompile live at 0x100
 *   paymaster-signer     OxidePaymaster.signer()      == our sponsor signer
 *   bundler-allowlisted  OxidePaymaster.$allowedBundler(bundler) == true
 *   registry-domainOwner Registry.domainOwner()       == our domainOwner (catches wrong-env / handshake wiring)
 *   paymaster-owner      OxidePaymaster.owner()       == the gated owner (R11)
 *   deposit/float/stake  >= the provided minimums     (optional; skipped by --skip-funding)
 *
 * Config comes from account-service/.env:
 *   OXIDE_ACCOUNT_L1_RPC_URL, OXIDE_ACCOUNT_CHAIN_ID, OXIDE_ACCOUNT_PAYMASTER, OXIDE_ACCOUNT_REGISTRY
 *   OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN | _PRIVATE_KEY  — expected sponsor signer
 *   OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN          | _PRIVATE_KEY  — expected bundler EOA
 *   OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN     | _PRIVATE_KEY  — expected Registry domainOwner
 *   OXIDE_ACCOUNT_PAYMASTER_OWNER_KMS_KEY_ARN  | _PRIVATE_KEY  — expected gated owner
 *
 *   tsx scripts/verify-bootstrap.ts [--skip-funding] [--min-deposit-wei W] [--min-float-wei W] [--min-stake-wei W]
 */

import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { config as loadEnv } from "dotenv"
import { type Address, type Hex, type PublicClient, getAddress } from "viem"
import { EntryPointAbi, OxidePaymasterAbi, readDomainOwner } from "@oxide/l1-contracts"

import { ENTRYPOINT, createL1PublicClient } from "../src/clients.js"
import {
  hasP256Precompile,
  isBundlerAllowlisted,
  paymasterSignerMatches,
  readPaymasterSigner,
} from "../src/preflight.js"
import { OperatorSigner } from "../src/signers/OperatorSigner.js"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
loadEnv({ path: resolve(SCRIPT_DIR, "../.env") })

export interface CheckRow {
  name: string
  pass: boolean
  detail: string
}

export interface FundingThresholds {
  minDeposit: bigint
  minFloat: bigint
  minStake: bigint
}

export interface VerifyInputs {
  publicClient: PublicClient
  entryPoint: Address
  paymaster: Address
  registry: Address
  signer: Address
  bundler: Address
  domainOwner: Address
  owner: Address
  /** null skips the deposit/float/stake threshold rows (pre-fund gate mode). */
  funding: FundingThresholds | null
}

const eq = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase()

export async function runBootstrapChecks(input: VerifyInputs): Promise<CheckRow[]> {
  const { publicClient, entryPoint, paymaster, registry } = input
  const read = (functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({
      address: paymaster,
      abi: OxidePaymasterAbi,
      functionName,
      args,
    } as any)

  const rows: CheckRow[] = []

  const p256 = await hasP256Precompile(publicClient)
  rows.push({
    name: "p256",
    pass: p256,
    detail: p256 ? "verify precompile live at 0x100" : "no precompile at 0x100",
  })

  const onChainSigner = await readPaymasterSigner(publicClient, paymaster)
  const signerOk = paymasterSignerMatches(onChainSigner, input.signer)
  rows.push({
    name: "paymaster-signer",
    pass: signerOk,
    detail: signerOk ? onChainSigner : `${onChainSigner} != expected ${input.signer}`,
  })

  const bundlerOk = await isBundlerAllowlisted(publicClient, paymaster, input.bundler)
  rows.push({
    name: "bundler-allowlisted",
    pass: bundlerOk,
    detail: `${input.bundler} allowed=${bundlerOk}`,
  })

  const onChainDomainOwner = await readDomainOwner(publicClient, registry)
  const domainOwnerOk = eq(onChainDomainOwner, input.domainOwner)
  rows.push({
    name: "registry-domainOwner",
    pass: domainOwnerOk,
    detail: domainOwnerOk
      ? onChainDomainOwner
      : `${onChainDomainOwner} != expected ${input.domainOwner}`,
  })

  const onChainOwner = (await read("owner")) as Address
  const ownerOk = eq(onChainOwner, input.owner)
  rows.push({
    name: "paymaster-owner",
    pass: ownerOk,
    detail: ownerOk ? onChainOwner : `${onChainOwner} != expected gated owner ${input.owner}`,
  })

  if (input.funding) {
    const [deposit, info, bundlerBalance] = await Promise.all([
      publicClient.readContract({
        address: entryPoint,
        abi: EntryPointAbi,
        functionName: "balanceOf",
        args: [paymaster],
      } as any) as Promise<bigint>,
      publicClient.readContract({
        address: entryPoint,
        abi: EntryPointAbi,
        functionName: "getDepositInfo",
        args: [paymaster],
      } as any) as Promise<{ stake: bigint }>,
      publicClient.getBalance({ address: input.bundler }),
    ])
    const thr = input.funding
    rows.push({
      name: "deposit",
      pass: deposit >= thr.minDeposit,
      detail: `${deposit} wei >= ${thr.minDeposit}`,
    })
    rows.push({
      name: "float",
      pass: bundlerBalance >= thr.minFloat,
      detail: `${bundlerBalance} wei >= ${thr.minFloat}`,
    })
    rows.push({
      name: "stake",
      pass: info.stake >= thr.minStake,
      detail: `${info.stake} wei >= ${thr.minStake}`,
    })
  }

  return rows
}

export const allPassed = (rows: CheckRow[]): boolean => rows.every((r) => r.pass)

// ─── env / cli wiring (main only) ─────────────────────────────────────────────────────────────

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

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function roleAddress(label: string, kmsEnv: string, keyEnv: string): Promise<Address> {
  const signer = await OperatorSigner.fromKeyMaterial({
    label,
    kmsKeyArn: process.env[kmsEnv],
    privateKey: optionalKey(keyEnv),
  })
  return signer.address
}

async function main() {
  const rpcUrl = reqEnv("OXIDE_ACCOUNT_L1_RPC_URL")
  const chainId = BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "11155111")
  const publicClient = createL1PublicClient(rpcUrl, chainId)
  const paymaster = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER"))
  const registry = getAddress(reqEnv("OXIDE_ACCOUNT_REGISTRY"))

  const funding: FundingThresholds | null = process.argv.includes("--skip-funding")
    ? null
    : {
        minDeposit: BigInt(flagValue("--min-deposit-wei") ?? "0"),
        minFloat: BigInt(flagValue("--min-float-wei") ?? "0"),
        minStake: BigInt(flagValue("--min-stake-wei") ?? "0"),
      }

  const rows = await runBootstrapChecks({
    publicClient,
    entryPoint: ENTRYPOINT,
    paymaster,
    registry,
    signer: await roleAddress(
      "paymaster-signer",
      "OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN",
      "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
    ),
    bundler: await roleAddress(
      "bundler",
      "OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN",
      "OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY",
    ),
    domainOwner: await roleAddress(
      "domain-owner",
      "OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN",
      "OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY",
    ),
    owner: await roleAddress(
      "owner",
      "OXIDE_ACCOUNT_PAYMASTER_OWNER_KMS_KEY_ARN",
      "OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY",
    ),
    funding,
  })

  for (const r of rows) console.log(`${r.pass ? "✓" : "✗"} ${r.name.padEnd(22)} ${r.detail}`)
  if (!allPassed(rows)) {
    console.error("\nverify-bootstrap: FAIL")
    process.exit(1)
  }
  console.log("\nverify-bootstrap: PASS")
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error(`\nverify-bootstrap failed: ${err?.message ?? err}`)
    process.exit(1)
  })
}
