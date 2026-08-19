/**
 * deploy-and-fund.local — single-operator bring-up + top-up + verify of the L1 ERC-4337 contracts.
 *
 * Production sponsorship is Pimlico-hosted; the OxidePaymaster deploy + deposit/stake/bundler-float
 * funding serve the SELF-MODE dev stack (anvil/sandbox — the local stand-in for Pimlico). The
 * MAINNET OxideAccountFactory deploys through the main contracts deploy (`pnpm run:deploy:mainnet`
 * with ALLOW_MAINNET_FACTORY_DEPLOY=1), which owns the recorded address's authority — so the
 * deploy-capable modes here refuse chain-id 1. Modes:
 *   --factory-only  deploy just the OxideAccountFactory (testnet/dev; refused on mainnet).
 *   default         deploy OxideAccountFactory + OxidePaymaster, then fund deposit + stake + bundler float.
 *   --fund-only     skip the deploy; top up an already-deployed paymaster (additive) when a balance runs low.
 *   --verify        read-only L1 health: baked signer, bundler allowlist, and the three balances. No key.
 *
 * A deploy writes the factory + paymaster into address-registry/deployed-contracts.json
 * (l1Addresses.<network>), so that one file is the whole deploy handoff — hand it back and we seed the
 * addresses into SSM.
 *
 * The paymaster-signer and bundler are passed as ADDRESSES (not keys), so this needs no KMS access.
 * The runtime SIGNERS (domain-owner, and in self mode paymaster-signer + bundler) live in the
 * service, not here.
 *
 * Config comes from account-service/.env:
 *   OXIDE_ACCOUNT_L1_RPC_URL, OXIDE_ACCOUNT_CHAIN_ID
 *   OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY        — signs the deploys + funding; becomes the owner
 *                                               (or L1_PRIVATE_KEY — the same funded EOA the L2 deploy uses)
 *   OXIDE_ACCOUNT_BUNDLER_ADDRESS             — baked into _firstAllowedBundler + the float recipient (self-mode legs only)
 *   OXIDE_ACCOUNT_PAYMASTER_SIGNER_ADDRESS    — baked into the immutable _signer (deploy / --verify)
 *   OXIDE_ACCOUNT_PAYMASTER                   — the deployed paymaster (--fund-only / --verify)
 *   PAYMASTER_DEPOSIT_ETH / PAYMASTER_STAKE_ETH / BUNDLER_FLOAT_ETH / UNSTAKE_DELAY_SEC (funding sizes)
 *
 *   tsx scripts/deploy-and-fund.local.ts [--execute] [--factory-only] [--fund-only] [--verify] [--force]
 *     default previews (sends nothing). --execute broadcasts. --factory-only deploys just the
 *     factory (needs only the RPC/chain/deployer vars). --fund-only tops up an existing paymaster.
 *     --verify is a read-only L1 check. --force redeploys when OXIDE_ACCOUNT_PAYMASTER is set.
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
  formatEther,
  getAddress,
  getContractAddress,
  http,
  parseEther,
} from "viem"
import {
  EntryPointAbi,
  OxidePaymasterAbi,
  deployOxideAccountFactory,
  deployOxidePaymaster,
} from "@oxide/l1-contracts"

import { ENTRYPOINT, chainFor, createL1PublicClient } from "../src/clients.js"
import { refusesMainnetDeploy } from "../src/mainnetDeployFence.js"
import { OperatorSigner } from "../src/signers/OperatorSigner.js"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
loadEnv({ path: resolve(SCRIPT_DIR, "../.env") })

/** deployed-contracts.json keys l1Addresses by network name, not chain-id. */
const NETWORK_FOR_CHAIN: Record<string, string> = {
  "31337": "sandbox",
  "11155111": "testnet",
  "1": "mainnet",
}

const REGISTRY_PATH = resolve(SCRIPT_DIR, "../../address-registry/deployed-contracts.json")

function reqEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required (set it in account-service/.env)`)
  return v
}

function reqKey(name: string): Hex {
  const v = reqEnv(name)
  if (!/^0x[0-9a-fA-F]{64}$/.test(v))
    throw new Error(`${name} must be a 0x-prefixed 32-byte private key`)
  return v as Hex
}

/** The deployer/funder key. The same funded EOA runs the L2 deploy, so accept its L1_PRIVATE_KEY too
 * — the operator sets one key, not two. */
function reqDeployerKey(): Hex {
  const raw = process.env.OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY ?? process.env.L1_PRIVATE_KEY
  if (!raw)
    throw new Error(
      "deployer key required: set OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY (or reuse L1_PRIVATE_KEY)",
    )
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw))
    throw new Error("deployer key must be a 0x-prefixed 32-byte private key")
  return raw as Hex
}

/** parseEther of an env value, or a default. */
function ethEnv(name: string, fallback: string): bigint {
  return parseEther(process.env[name] ?? fallback)
}

const eq = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase()

/**
 * Merge the deployed factory + paymaster into deployed-contracts.json's l1Addresses.<network>, so the
 * registry file is the single deploy handoff. Additive: preserves token/portal and every other slot
 * (sync-from-oxide later overwrites only token/portal, so factory/paymaster survive a sync).
 */
function writeRegistry(chainId: bigint, factory: Address, paymaster?: Address): string {
  const network = NETWORK_FOR_CHAIN[chainId.toString()]
  if (!network) throw new Error(`no deployed-contracts.json network name for chain-id ${chainId}`)
  const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8")) as Record<string, any>
  const l1Addresses = (registry.l1Addresses ??= {})
  l1Addresses[network] = {
    ...(l1Addresses[network] ?? {}),
    factory,
    ...(paymaster ? { paymaster } : {}),
  }
  writeFileSync(REGISTRY_PATH, `${JSON.stringify(registry, null, 2)}\n`)
  return network
}

export interface Funding {
  floatWei: bigint
  depositWei: bigint
  stakeWei: bigint
  unstakeDelaySec: number
}

export interface L1Checks {
  onSigner: Address
  signerOk: boolean
  bundlerOk: boolean
  deposit: bigint
  stake: bigint
  floatBalance: bigint
}

/** Read-only L1 health: the paymaster's baked signer + bundler allowlist, and the three balances. */
export async function verifyL1(input: {
  publicClient: PublicClient
  paymaster: Address
  signer: Address
  bundler: Address
}): Promise<L1Checks> {
  const { publicClient, paymaster, signer, bundler } = input
  const readPm = (fn: string, args: readonly unknown[] = []) =>
    publicClient.readContract({
      address: paymaster,
      abi: OxidePaymasterAbi,
      functionName: fn,
      args,
    } as any)
  const [onSigner, bundlerAllowed] = (await Promise.all([
    readPm("signer"),
    readPm("$allowedBundler", [bundler]),
  ])) as [Address, boolean]
  const deposit = (await publicClient.readContract({
    address: ENTRYPOINT,
    abi: EntryPointAbi,
    functionName: "balanceOf",
    args: [paymaster],
  } as any)) as bigint
  const info = (await publicClient.readContract({
    address: ENTRYPOINT,
    abi: EntryPointAbi,
    functionName: "getDepositInfo",
    args: [paymaster],
  } as any)) as { stake: bigint }
  const floatBalance = await publicClient.getBalance({ address: bundler })
  return {
    onSigner,
    signerOk: eq(onSigner, signer),
    bundlerOk: bundlerAllowed,
    deposit,
    stake: info.stake,
    floatBalance,
  }
}

export interface FundInput {
  publicClient: PublicClient
  wallet: WalletClient
  paymaster: Address
  bundler: Address
  funding: Funding
}

/**
 * Fund the paymaster's three liveness balances from the wallet (= owner). Additive and per-leg: a
 * zero amount skips that leg, so a re-run can top up just the deposit. deposit is permissionless;
 * addStake is onlyOwner.
 */
export async function fundPaymaster(input: FundInput): Promise<void> {
  const { publicClient, wallet, paymaster, bundler, funding } = input

  if (funding.depositWei > 0n) {
    const deposit = await wallet.writeContract({
      address: ENTRYPOINT,
      abi: EntryPointAbi,
      functionName: "depositTo",
      args: [paymaster],
      value: funding.depositWei,
    } as any)
    await publicClient.waitForTransactionReceipt({ hash: deposit })
    console.log(`deposit   +${formatEther(funding.depositWei)} ETH (${deposit})`)
  }

  if (funding.stakeWei > 0n) {
    const stake = await wallet.writeContract({
      address: paymaster,
      abi: OxidePaymasterAbi,
      functionName: "addStake",
      args: [funding.unstakeDelaySec],
      value: funding.stakeWei,
    } as any)
    await publicClient.waitForTransactionReceipt({ hash: stake })
    console.log(
      `stake     +${formatEther(funding.stakeWei)} ETH, delay ${
        funding.unstakeDelaySec
      }s (${stake})`,
    )
  }

  if (funding.floatWei > 0n) {
    const float = await wallet.sendTransaction({ to: bundler, value: funding.floatWei } as any)
    await publicClient.waitForTransactionReceipt({ hash: float })
    console.log(`float     +${formatEther(funding.floatWei)} ETH → bundler (${float})`)
  }
}

export interface DeployAndFundInput extends Omit<FundInput, "paymaster"> {
  signer: Address
}

/**
 * Deploy the stack, assert the paymaster baked the expected signer + bundler, then fund it. Fails
 * closed if the immutable args don't match — the dev-path stand-in for fund-operator's pre-fund gate.
 */
export async function deployAndFund(
  input: DeployAndFundInput,
): Promise<{ factory: Address; paymaster: Address }> {
  const { publicClient, wallet, signer, bundler, funding } = input

  const factory = await deployOxideAccountFactory(wallet, publicClient)
  const paymaster = await deployOxidePaymaster(wallet, publicClient, ENTRYPOINT, signer, bundler)
  console.log(`factory   ${factory}`)
  console.log(`paymaster ${paymaster}`)

  const checks = await verifyL1({ publicClient, paymaster, signer, bundler })
  if (!checks.signerOk)
    throw new Error(`paymaster.signer() is ${checks.onSigner}, expected ${signer}`)
  if (!checks.bundlerOk) throw new Error(`bundler ${bundler} is not allowlisted on the paymaster`)

  await fundPaymaster({ publicClient, wallet, paymaster, bundler, funding })
  return { factory, paymaster }
}

async function main() {
  const execute = process.argv.includes("--execute")
  const verify = process.argv.includes("--verify")
  const fundOnly = process.argv.includes("--fund-only")
  const factoryOnly = process.argv.includes("--factory-only")
  const force = process.argv.includes("--force")

  const rpc = reqEnv("OXIDE_ACCOUNT_L1_RPC_URL")
  const chainId = BigInt(reqEnv("OXIDE_ACCOUNT_CHAIN_ID"))

  if (refusesMainnetDeploy(chainId, { factoryOnly, fundOnly, verify })) {
    throw new Error(
      "mainnet factory/paymaster deploys are refused here — run the contracts deploy " +
        "(pnpm run:deploy:mainnet, ALLOW_MAINNET_FACTORY_DEPLOY=1 for a first factory). " +
        "--fund-only and --verify remain available on mainnet.",
    )
  }

  const publicClient = createL1PublicClient(rpc, chainId)

  // ── factory-only mode: testnet/dev factory deploys (mainnet factories go through the main
  //    contracts deploy — refused above). Sponsorship is Pimlico-hosted, so the factory (the
  //    initCode target) is the only contract this mode deploys. ─────
  if (factoryOnly) {
    const deployer = await OperatorSigner.fromKeyMaterial({
      label: "deployer",
      privateKey: reqDeployerKey(),
    })
    console.log(`chain             ${chainId}  (factory-only)`)
    console.log(`deployer / owner  ${deployer.address}`)
    if (!execute) {
      const nonce = await publicClient.getTransactionCount({
        address: deployer.address,
        blockTag: "pending",
      })
      console.log(
        `predicted factory ${getContractAddress({ from: deployer.address, nonce: BigInt(nonce) })}`,
      )
      console.log(
        "\n[preview] pass --execute to deploy + write the factory into deployed-contracts.json.",
      )
      return
    }
    const wallet = createWalletClient({
      account: deployer.localAccount,
      chain: chainFor(chainId),
      transport: http(rpc),
    })
    const factory = await deployOxideAccountFactory(wallet, publicClient)
    console.log(`factory   ${factory}`)
    const network = writeRegistry(chainId, factory)
    console.log(`\nwrote factory into l1Addresses.${network} of ${REGISTRY_PATH}.`)
    console.log(
      "hand that file back — it is the single deploy handoff; we seed the addresses into SSM.",
    )
    return
  }

  const bundler = getAddress(reqEnv("OXIDE_ACCOUNT_BUNDLER_ADDRESS"))

  // ── verify mode: read-only, no deployer key ─────────────────────────────────
  if (verify) {
    const paymaster = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER"))
    const signer = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER_SIGNER_ADDRESS"))
    const c = await verifyL1({ publicClient, paymaster, signer, bundler })
    console.log(`paymaster         ${paymaster}`)
    console.log(`signer            ${c.onSigner}  ${c.signerOk ? "✓" : `✗ expected ${signer}`}`)
    console.log(`bundler allowed   ${c.bundlerOk ? "✓" : "✗ not allowlisted"}`)
    console.log(
      `deposit           ${formatEther(c.deposit)} ETH${c.deposit > 0n ? "" : "  ✗ empty"}`,
    )
    console.log(`stake             ${formatEther(c.stake)} ETH`)
    console.log(
      `bundler float     ${formatEther(c.floatBalance)} ETH${
        c.floatBalance > 0n ? "" : "  ✗ empty"
      }`,
    )
    const ok = c.signerOk && c.bundlerOk && c.deposit > 0n && c.floatBalance > 0n
    if (!ok) {
      console.error("\n✗ L1 verification failed")
      process.exit(1)
    }
    console.log("\n✓ L1 checks passed")
    return
  }

  const funding: Funding = {
    floatWei: ethEnv("BUNDLER_FLOAT_ETH", "0.05"),
    depositWei: ethEnv("PAYMASTER_DEPOSIT_ETH", "0.1"),
    stakeWei: ethEnv("PAYMASTER_STAKE_ETH", "0.01"),
    unstakeDelaySec: Number(process.env.UNSTAKE_DELAY_SEC ?? "86400"),
  }

  const deployer = await OperatorSigner.fromKeyMaterial({
    label: "deployer",
    privateKey: reqDeployerKey(),
  })

  console.log(`chain             ${chainId}  ${fundOnly ? "(fund-only)" : ""}`)
  console.log(`deployer / owner  ${deployer.address}`)
  console.log(`bundler           ${bundler}`)
  console.log(
    `funding           deposit ${formatEther(funding.depositWei)} / stake ${formatEther(
      funding.stakeWei,
    )} / float ${formatEther(funding.floatWei)} ETH`,
  )

  const walletFor = () =>
    createWalletClient({
      account: deployer.localAccount,
      chain: chainFor(chainId),
      transport: http(rpc),
    })

  // ── top-up mode: fund an already-deployed paymaster ─────────────────────────
  if (fundOnly) {
    const paymaster = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER"))
    console.log(`paymaster         ${paymaster}`)
    if (!execute) {
      console.log(
        "\n[preview] pass --execute to top up the existing paymaster (additive; zero legs skipped).",
      )
      return
    }
    await fundPaymaster({ publicClient, wallet: walletFor(), paymaster, bundler, funding })
    console.log("\ntop-up complete.")
    return
  }

  // ── deploy mode: fresh factory + paymaster, then fund ───────────────────────
  const signer = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER_SIGNER_ADDRESS"))
  console.log(`paymaster signer  ${signer}`)
  console.log(`entrypoint        ${ENTRYPOINT}`)

  const seeded = process.env.OXIDE_ACCOUNT_PAYMASTER
  if (seeded && !force) {
    throw new Error(
      `OXIDE_ACCOUNT_PAYMASTER is already set (${seeded}) — use --fund-only to top it up, or --force ` +
        "to deploy a fresh stack.",
    )
  }

  if (!execute) {
    const nonce = await publicClient.getTransactionCount({
      address: deployer.address,
      blockTag: "pending",
    })
    console.log(
      `predicted factory   ${getContractAddress({ from: deployer.address, nonce: BigInt(nonce) })}`,
    )
    console.log(
      `predicted paymaster ${getContractAddress({
        from: deployer.address,
        nonce: BigInt(nonce + 1),
      })}`,
    )
    console.log(
      "\n[preview] pass --execute to deploy + fund + write the addresses into deployed-contracts.json.",
    )
    return
  }

  const { factory, paymaster } = await deployAndFund({
    publicClient,
    wallet: walletFor(),
    signer,
    bundler,
    funding,
  })

  const network = writeRegistry(chainId, factory, paymaster)
  console.log(`\nwrote factory + paymaster into l1Addresses.${network} of ${REGISTRY_PATH}.`)
  console.log(
    "hand that file back — it is the single deploy handoff; we seed the addresses into SSM.",
  )
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error(`\ndeploy-and-fund failed: ${err?.message ?? err}`)
    process.exit(1)
  })
}
