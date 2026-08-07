/**
 * Unified Deployment Script
 *
 * This script handles contract deployments for both sandbox and testnet environments.
 * It supports:
 * - Idempotent deployments (safe to re-run)
 * - Partial deployments (include/exclude contracts)
 * - FPC reuse for fee payment
 * - Crash-resilient progress saving
 *
 * Usage:
 *   import { deployContracts } from "./deploy.js"
 *   await deployContracts({ network: Network.SANDBOX, version: "0.6.0" })
 */

import { readFileSync, writeFileSync, existsSync } from "fs"
import { dirname, resolve as resolvePath } from "path"
import { execFileSync } from "child_process"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ContractInitializationStatus } from "@aztec/aztec.js/wallet"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import {
  SendInteractionOptions,
  DeployOptions as AztecDeployOptions,
} from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr"
import {
  ContractService,
  NodeContractServiceStorage,
  DEFAULT_CONTRACTS,
  TESTNET_TIMEOUT,
  PublicKeyRegistry,
  TokenService,
  ContractName,
  ObsidionFeeJuicePaymentMethod,
  PasswordFPCPaymentMethod,
  getBlockBaseMaxFees,
  getAppAttestCertChainVkeyHash,
  getAppAttestRootCaHash,
  Network,
  L1_RPC_URL,
} from "@obsidion/sdk"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  EMAIL_REGISTRY_URL,
  L1_CHAIN_ID,
  TESTNET_NODE_URL,
} from "@obsidion/core/constants"
import { FPCDeployer } from "./fpc/FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "./fpc/FeeJuiceBridgeHandler.js"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { OidcKeyRegistryServer } from "../email-registry/src/services/OidcKeyRegistryServer.js"
import { FPCManager } from "./fpc/FPCManager.js"
import {
  buildClaimFpcConfig,
  hashClaimFpcConfig,
  loadOxideTupleForDeploy,
  resolveClaimFpcSipaPins,
  resolveDomainOwnerPubKey,
} from "./claimFpcConfig.js"
import {
  DeployOptions,
  DeployableContract,
  NetworkType,
  ContractInfoByVersion,
  DeploymentResult,
  DeploymentSummary,
} from "./deploy.types.js"
import { assertFpcPassword } from "./secrets/assertFpcPassword.js"
import { resolvePasswordFpc } from "./fpc/resolvePasswordFpc.js"
import dotenv from "dotenv"
import type { Address, PublicClient, WalletClient } from "viem"
dotenv.config()

// ─────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────

const DEFAULT_REGISTRY_PATH = "./address-registry/deployed-contracts.json"
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const
const OXIDE_TEST_TOKEN_DECIMALS = 18
const CAPS_RATE = 10n ** 18n
const CAPS_GLOBAL_LIMIT = 500_000n * 10n ** 18n

// Network defaults. Private-API RPC URLs (Alchemy, Infura) must come from env.
const NETWORK_DEFAULTS = {
  sandbox: {
    nodeUrl: AZTEC_NODE_URL,
    l1RpcUrl: L1_RPC_URL.LOCAL,
    l1ChainId: L1_CHAIN_ID.LOCAL,
  },
  testnet: {
    nodeUrl: TESTNET_NODE_URL,
    l1RpcUrl: process.env.L1_RPC_URL_TESTNET || L1_RPC_URL.SEPOLIA,
    l1ChainId: L1_CHAIN_ID.SEPOLIA,
  },
  mainnet: {
    nodeUrl: process.env.NODE_URL_MAINNET || "",
    l1RpcUrl: process.env.L1_RPC_URL_MAINNET || "",
    l1ChainId: L1_CHAIN_ID.MAINNET,
  },
} as const

interface AztecL1Wiring {
  registry: Address
  rollup: Address
  rollupVersion: bigint
}

async function deployLocalSandboxL1Stack(
  walletClient: WalletClient,
  publicClient: PublicClient,
  aztec: AztecL1Wiring,
): Promise<{ tokenPortal: Address; testToken: Address; pool: Address }> {
  const {
    OxidePortalAbi,
    OxidePortalBytecode,
    TestERC20Abi,
    TestERC20Bytecode,
    PoolAbi,
    PoolBytecode,
  } = await import("@oxide/l1-contracts")
  const account = walletClient.account!
  const owner = account.address

  const tokenHash = await walletClient.deployContract({
    account,
    chain: walletClient.chain!,
    abi: TestERC20Abi,
    bytecode: TestERC20Bytecode,
    args: ["BOLD", "BOLD", owner],
  })
  const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
  const testToken = tokenReceipt.contractAddress!

  const poolHash = await walletClient.deployContract({
    account,
    chain: walletClient.chain!,
    abi: PoolAbi,
    bytecode: PoolBytecode,
    args: [aztec.rollup, owner],
  })
  const poolReceipt = await publicClient.waitForTransactionReceipt({ hash: poolHash })
  const pool = poolReceipt.contractAddress!

  const portalHash = await walletClient.deployContract({
    account,
    chain: walletClient.chain!,
    abi: OxidePortalAbi,
    bytecode: OxidePortalBytecode,
    args: [
      owner,
      pool,
      ZERO_ADDRESS, // certManager — sandbox has no TEE attestation
      ZERO_ADDRESS, // nitroValidator
      testToken, // underlying
      aztec.registry, // portal resolves rollup + inbox/outbox from the registry by version
      aztec.rollupVersion,
      {
        frozenNotes: ZERO_ADDRESS,
        frozenDeposit: ZERO_ADDRESS,
        unprocessedDeposit: ZERO_ADDRESS,
      },
      CAPS_RATE,
      CAPS_GLOBAL_LIMIT,
    ],
  })
  const portalReceipt = await publicClient.waitForTransactionReceipt({ hash: portalHash })
  const tokenPortal = portalReceipt.contractAddress!

  return { tokenPortal, testToken, pool }
}

async function initializeLocalSandboxPortal(
  walletClient: WalletClient,
  publicClient: PublicClient,
  portalAddress: Address,
  l2BridgeAddress: AztecAddress,
): Promise<void> {
  const { OxidePortalAbi } = await import("@oxide/l1-contracts")
  const { getContract } = await import("viem")
  const portal = getContract({
    address: portalAddress,
    abi: OxidePortalAbi,
    client: { public: publicClient, wallet: walletClient },
  })
  const hash = await portal.write.initialize([l2BridgeAddress.toString()], {
    account: walletClient.account!,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

async function mintTestTokens(
  walletClient: WalletClient,
  publicClient: PublicClient,
  tokenAddress: Address,
  recipient: Address,
  amount: bigint,
): Promise<void> {
  const { TestERC20Abi } = await import("@oxide/l1-contracts")
  const { getContract } = await import("viem")
  const token = getContract({
    address: tokenAddress,
    abi: TestERC20Abi,
    client: { public: publicClient, wallet: walletClient },
  })
  const hash = await token.write.mint([recipient, amount], {
    account: walletClient.account!,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

// ─────────────────────────────────────────────────────────────
// Helper Functions
// ─────────────────────────────────────────────────────────────

/**
 * Determine if a contract should be deployed based on includes/excludes
 *
 * Logic:
 * - If excludes contains the contract, return false
 * - If includes is specified and doesn't contain the contract, return false
 * - Otherwise, return true (includes not specified = deploy all)
 */
function shouldDeploy(contractName: DeployableContract, options: DeployOptions): boolean {
  // Excludes take precedence
  if (options.excludes?.includes(contractName)) {
    return false
  }

  // If includes is specified, only deploy what's in the list
  if (options.includes && options.includes.length > 0) {
    return options.includes.includes(contractName)
  }

  // No includes specified = deploy all (minus excludes)
  return true
}

/**
 * Load existing contract addresses from deployed-contracts.json into ContractService
 * This enables FPC reuse and idempotency checks
 */
async function loadRegistryIntoContractService(
  contractService: ContractService,
  registryPath: string,
  version: string,
  network: NetworkType,
): Promise<void> {
  if (!existsSync(registryPath)) {
    console.log(`No registry file found at ${registryPath}, starting fresh`)
    return
  }

  try {
    const content = readFileSync(registryPath, "utf8")
    const registry = JSON.parse(content) as ContractInfoByVersion

    const versionData = registry[version]
    if (!versionData) {
      console.log(`No data for version ${version} in registry`)
      return
    }

    let loadedCount = 0
    for (const [contractName, contractInfo] of Object.entries(versionData)) {
      const address = (contractInfo as any)?.address?.[network]
      if (address) {
        try {
          await contractService.setContractAddress(
            contractName as ContractName,
            AztecAddress.fromStringUnsafe(address),
          )
          loadedCount++
        } catch {
          // Contract name might not be in DEFAULT_CONTRACTS, skip
        }
      }
    }

    console.log(`Loaded ${loadedCount} contract addresses from registry for ${network}/${version}`)
  } catch (error) {
    console.warn(`Error loading registry from ${registryPath}:`, error)
  }
}

/**
 * Checkpoint the registry to S3 after each save; gated on REGISTRY_S3_BUCKET
 * (CI only). Writes the versioned key only (latest.json flips on success) with
 * Cache-Control:no-store so CloudFront can't cache a partial. Best-effort: the
 * workflow's end-of-job persist step is the backstop.
 */
function checkpointRegistryToS3(registryPath: string, version: string): void {
  const bucket = process.env.REGISTRY_S3_BUCKET
  if (!bucket) return
  try {
    // Shell out to the AWS CLI (present on runners, same credential chain)
    // rather than adding an SDK dependency for one call.
    execFileSync(
      "aws",
      [
        "s3",
        "cp",
        registryPath,
        `s3://${bucket}/addresses/${version}.json`,
        "--content-type",
        "application/json",
        "--cache-control",
        "no-store",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    )
    console.log(`   ☁️  Checkpointed registry to s3://${bucket}/addresses/${version}.json`)
  } catch (err) {
    console.warn(
      `   ⚠️  S3 registry checkpoint failed (continuing; end-of-job persist is the backstop): ${
        err instanceof Error ? err.message : err
      }`,
    )
  }
}

/**
 * Save deployment progress to registry immediately after each deployment
 * This ensures crash recovery - if the script fails, we don't lose deployed contracts
 */
function saveDeploymentProgress(
  contractName: string,
  address: string,
  artifactHash: string,
  options: DeployOptions,
  configHash?: string,
): void {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH

  // Read current registry
  let registry: ContractInfoByVersion = {}
  try {
    if (existsSync(registryPath)) {
      registry = JSON.parse(readFileSync(registryPath, "utf8"))
    }
  } catch {
    console.warn(`Could not read existing registry, creating new one`)
  }

  // Ensure version exists
  if (!registry[options.version]) {
    registry[options.version] = {}
  }

  // Get existing entry or create new one
  const existingEntry = registry[options.version][contractName] || {
    address: { testnet: "", mainnet: "", sandbox: "" },
    artifactHash: "",
  }

  // Update the entry
  registry[options.version][contractName] = {
    ...existingEntry,
    address: {
      ...(existingEntry as any).address,
      [options.network]: address,
    },
    artifactHash,
    // Only contracts with a deploy-time-immutable config carry one; omitting the key entirely
    // keeps the record shape unchanged for the rest.
    ...(configHash ? { configHash } : {}),
  }

  // Write locally, then checkpoint to S3 on CI so each contract is durable on save.
  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved ${contractName} to registry`)
  checkpointRegistryToS3(registryPath, options.version)
}

/** The config fingerprint recorded at the last deploy, or undefined if the record predates it. */
function getSavedConfigHash(contractName: string, options: DeployOptions): string | undefined {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH
  try {
    if (!existsSync(registryPath)) return undefined
    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ContractInfoByVersion
    const entry = registry[options.version]?.[contractName] as { configHash?: string } | undefined
    return entry?.configHash || undefined
  } catch {
    return undefined
  }
}

function getSavedArtifactHash(contractName: string, options: DeployOptions): string | undefined {
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH

  try {
    if (!existsSync(registryPath)) {
      return undefined
    }

    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ContractInfoByVersion
    const entry = registry[options.version]?.[contractName]
    return entry?.artifactHash || undefined
  } catch {
    return undefined
  }
}

// ANSI (bold cyan / bold yellow) so step banners stand out in GH Actions logs,
// which render ANSI. Skips are always announced — a step that logs nothing is
// indistinguishable from a step that never ran.
const ANSI_STEP = "\x1b[1;36m"
const ANSI_SKIP = "\x1b[1;33m"
const ANSI_RESET = "\x1b[0m"

/** Banner for a step that is doing work. */
function logStep(label: string, message: string, emoji = "📦"): void {
  console.log(`\n${ANSI_STEP}${"━".repeat(56)}${ANSI_RESET}`)
  console.log(`${ANSI_STEP}${emoji} Step ${label}: ${message}${ANSI_RESET}`)
}

/** Banner for a step that is skipped (out of scope, gated off, or already done). */
function logSkip(label: string, message: string): void {
  console.log(`\n${ANSI_SKIP}⏭  Step ${label}: ${message}${ANSI_RESET}`)
}

/**
 * Save L1 contract addresses to the registry's top-level `l1Addresses`
 * section, keyed by network, merging over existing slots.
 *
 * Only sandbox writes here now: the local anvil stack is obsidion-deployed
 * end to end. On testnet+ the L1 contracts (token, portal) are oxide-owned —
 * the runtime reads them from the manifest, and sync-from-oxide owns the
 * registry-file fallback slots; deploy.ts writes no L1 contract there. It writes
 * no account factory either: the mainnet OxideAccountFactory is deployed
 * out-of-band by the operator runbook and its address is published straight
 * into the registry `l1Addresses.mainnet.factory`.
 */
function saveL1Addresses(
  version: string,
  network: string,
  addresses: { token: string; portal: string },
  registryPath: string = DEFAULT_REGISTRY_PATH,
): void {
  let registry: Record<string, unknown> = {}
  try {
    if (existsSync(registryPath)) {
      registry = JSON.parse(readFileSync(registryPath, "utf8"))
    }
  } catch {
    console.warn(`Could not read existing registry, creating new one`)
  }

  // Versioned so v4 (0.0.2) and v5 (0.0.3) L1 addresses coexist: registry[version].l1Addresses[network].
  const versionBlock = (registry[version] as Record<string, unknown>) || {}
  const l1Addresses = (versionBlock.l1Addresses as Record<string, unknown>) || {}
  const existing = (l1Addresses[network] as Record<string, unknown>) || {}
  l1Addresses[network] = { ...existing, ...addresses }
  versionBlock.l1Addresses = l1Addresses
  registry[version] = versionBlock

  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved L1 addresses for ${network} to registry`)
}

async function createDeploymentGasSettings(
  wallet: ObsidionWalletBackend,
  maxFeesMultiplier = 1,
): Promise<GasSettings> {
  const [maxFeesPerGas, { txsLimits }] = await Promise.all([
    getBlockBaseMaxFees(wallet.node),
    wallet.node.getNodeInfo(),
  ])
  return GasSettings.fallback({
    maxFeesPerGas: maxFeesPerGas.mul(maxFeesMultiplier),
    gasLimits: Gas.from(txsLimits.gas),
  })
}

/**
 * Load the admin account; deploy it only when a bootstrap fee payer is available.
 *
 * The deploy script never bridges fee juice to the admin account: every network's
 * admin already exists, and steady-state fee payment goes through FPCs. Fresh-network
 * genesis: sandbox uses the canonical SponsoredFPC; testnet passes Aztec's testnet
 * SponsoredFPC via --sponsoredFpcAddress; mainnet genesis is a manual runbook
 * operation (see docs/deploy-runbook.md).
 */
async function bootstrapAdminAccount(
  wallet: ObsidionWalletBackend,
  adminSecretKey: Fr,
  adminSalt: Fr,
  adminSigningKey: Fq | undefined,
  getBootstrapPaymentMethod?: () => Promise<FeePaymentMethod>,
): Promise<{ adminAccount: Account; adminAddress: AztecAddress }> {
  // Register the admin instance on PXE first (idempotent). `run:deploy` starts
  // each invocation with `rm -rf pxe-*`, so without this the subsequent
  // `getContractMetadata` call has no local knowledge of the admin and returns
  // not-initialized — even when admin is live on chain. `getAdminAccount`
  // handles register + add-to-wallet in one shot and never deploys.
  const adminAccount = await wallet.getAdminAccount(adminSecretKey, adminSalt, adminSigningKey)
  const adminAddress = adminAccount.getAddress()
  console.log(`   Admin future address: ${adminAddress.toString()}`)

  // Now that PXE has the instance registered, `getContractMetadata` reflects
  // on-chain state (queries the nullifier tree for the init-nullifier). Any
  // genuinely-deployed admin reports INITIALIZED here.
  const metadata = await wallet.getContractMetadata(adminAddress)
  if (metadata.initializationStatus === ContractInitializationStatus.INITIALIZED) {
    console.log(`   Admin already deployed, loaded from chain.`)
    return { adminAccount, adminAddress }
  }

  if (!getBootstrapPaymentMethod) {
    throw new Error(
      "Admin account is not deployed and no bootstrap fee payer is available. The deploy " +
        "script never bridges fee juice to the admin; pass --sponsoredFpcAddress (testnet " +
        "genesis) or follow the fresh-network genesis procedure in docs/deploy-runbook.md.",
    )
  }

  console.log(`   Admin not deployed, deploying with bootstrap payer...`)
  const bootstrapPaymentMethod = await getBootstrapPaymentMethod()
  // createAdminAccount is idempotent on PXE registration (our admin is already
  // registered via the earlier getAdminAccount call), and will execute the
  // deploy tx since metadata says not-initialized. Once it returns, the same
  // adminAccount handle from the earlier load is valid to send txs with.
  await wallet.createAdminAccount(
    adminSecretKey,
    adminSalt,
    adminSigningKey,
    bootstrapPaymentMethod,
  )
  console.log(`   Admin deployed with bootstrap payer.`)

  return { adminAccount, adminAddress }
}

/**
 * Create send options with fee payment method
 *
 * This is needed because passing { from: address } to .send() overrides
 * the wallet's default options instead of merging with them.
 *
 * If no explicit feePaymentMethod is provided, uses wallet's default
 * (which uses our FPC with ObsidionFeeJuicePaymentMethod after it's deployed).
 */
async function createSendOptions(
  wallet: ObsidionWalletBackend,
  from: AztecAddress,
  feePaymentMethod?: FeePaymentMethod,
): Promise<SendInteractionOptions> {
  // If explicit payment method provided (e.g., during bootstrap), use it
  if (feePaymentMethod) {
    return {
      from,
      fee: {
        paymentMethod: feePaymentMethod,
        gasSettings: await createDeploymentGasSettings(wallet, 2),
      },
    }
  }

  // Otherwise, use wallet's default (our FPC with ObsidionFeeJuicePaymentMethod)
  return wallet.getDefaultSendOptions(from)
}

/**
 * Create deploy options with fee payment method (for contract deployments)
 *
 * If no explicit feePaymentMethod is provided, uses wallet's default
 * (which uses our FPC with ObsidionFeeJuicePaymentMethod after it's deployed).
 */
async function createDeployOptions(
  wallet: ObsidionWalletBackend,
  from: AztecAddress,
  feePaymentMethod?: FeePaymentMethod,
  additionalOptions?: Partial<AztecDeployOptions>,
): Promise<AztecDeployOptions> {
  // If explicit payment method provided (e.g., during bootstrap), use it
  if (feePaymentMethod) {
    return {
      from,
      ...additionalOptions,
      fee: {
        paymentMethod: feePaymentMethod,
        gasSettings: await createDeploymentGasSettings(wallet, 2),
      },
    }
  }

  // Otherwise, use wallet's default and merge with additional options
  const defaultOptions = await wallet.getDefaultSendOptions(from)
  return {
    ...defaultOptions,
    ...additionalOptions,
  }
}

// ─────────────────────────────────────────────────────────────
// Shared Paylink Recompilation Logic
// ─────────────────────────────────────────────────────────────

interface PaylinkCompileResult {
  /** Map of camelCase contract name → class ID (e.g. { paylinkEmail: "0x..." }) */
  classIds: Record<string, string>
}

interface ZkJwtVkeyHashRefreshResult {
  oldHash: string
  newHash: string
  changed: boolean
}

/**
 * Recompile the zkJWT circuit, derive its verification key, compute the plain
 * Poseidon2 hash of the vk fields, and write it to the `ZKJWT_VKEY_HASH`
 * constant in `@obsidion/core/constants` — alongside refreshing the committed
 * binary vk at `circuits/zkJWT/target/vk/vk`.
 *
 * the vkey hash is no longer a baked global in `paylink_email` (it is a
 * per-deposit note binding the SDK sources from `ZKJWT_VKEY_HASH`), so this no
 * longer touches Noir source, and recompile ordering vs `paylink_email` no
 * longer matters for any class id. The constant and the committed vk are
 * written from the SAME bb output, so they can never disagree — Check D in
 * check-paylink-freshness.ts enforces exactly that pairing.
 *
 * Idempotent at the file-diff level: when the recomputed hash equals the
 * current constant, the constant file is left untouched; the binary vk is
 * rewritten with identical bytes (no git diff). `nargo compile` still runs
 * (artifact mtime moves) and `bb write_vk` writes a tempdir, cleaned up after.
 *
 * Throws on any failure (toolchain missing, compile failure, vk length
 * mismatch). Callers decide whether to catch (Step H best-effort) or
 * propagate (default-deploy auto-refresh, fail-fast).
 */
async function refreshZkJwtVkeyHash(): Promise<ZkJwtVkeyHashRefreshResult> {
  const {
    readFileSync: readFs,
    writeFileSync: writeFs,
    copyFileSync,
    renameSync,
    unlinkSync,
    rmSync,
    mkdtempSync,
    mkdirSync,
  } = await import("fs")
  const { resolve, join, dirname } = await import("path")
  const { execSync } = await import("child_process")
  const { tmpdir } = await import("os")
  const { fileURLToPath } = await import("url")
  const { poseidon2Hash } = await import("@aztec/foundation/crypto/poseidon")
  const { Fr } = await import("@aztec/aztec.js/fields")
  const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

  // 0. Toolchain preflight — opaque ENOENT errors from execSync are hard to diagnose.
  const requireTool = (tool: string) => {
    try {
      execSync(`command -v ${tool}`, { stdio: "ignore" })
    } catch {
      throw new Error(
        `refreshZkJwtVkeyHash: ${tool} not found on PATH; install via aztec-up or check $PATH`,
      )
    }
  }
  requireTool("aztec-nargo")
  requireTool("bb")

  const zkJwtDir = resolve(repoRoot, "packages/contracts/circuits/zkJWT")
  const zkJwtArtifactPath = resolve(zkJwtDir, "target/zkJWT.json")

  // Atomic write (tempfile + rename), used for both the committed binary vk
  // and the core constant.
  const writeAtomic = (path: string, data: string | Buffer) => {
    const tmpPath = `${path}.tmp-${process.pid}`
    try {
      writeFs(tmpPath, data)
      renameSync(tmpPath, path)
    } catch (err) {
      try {
        unlinkSync(tmpPath)
      } catch {}
      throw err
    }
  }

  // 1. Compile zkJWT. Brillig soundness warnings on sha256/jwt_lib are pre-existing
  //    dependency warnings, not failures.
  console.log("   Compiling zkJWT circuit...")
  execSync("aztec-nargo compile", { cwd: zkJwtDir, stdio: "inherit" })

  // 1a. Sync the freshly-compiled zkJWT artifact into src/artifacts/target/zkJWT/.
  //     `nargo compile` only writes to circuits/zkJWT/target/, but every consumer
  //     (mobile bb-rn, sdk, contracts service) loads from src/artifacts/target/.
  //     Without this copy the two diverge: paylink_email gets compiled against the
  //     fresh VKEY_HASH while mobile generates proofs against the stale artifact,
  //     causing `Recursive Ultra Verifier: VK Hash Mismatch` at claim time.
  //     `bash scripts/build_contracts.sh` does an equivalent copy for paylinks
  //     ("Copying compiled outputs … to src/artifacts/target/paylink_*"); this
  //     mirrors that behavior for the zkJWT circuit.
  const zkJwtCanonicalDir = resolve(repoRoot, "packages/contracts/src/artifacts/target/zkJWT")
  const zkJwtCanonicalPath = resolve(zkJwtCanonicalDir, "zkJWT.json")
  mkdirSync(zkJwtCanonicalDir, { recursive: true })
  copyFileSync(zkJwtArtifactPath, zkJwtCanonicalPath)
  console.log(`   Synced zkJWT artifact → ${zkJwtCanonicalPath}`)

  // 2. Derive the VK via bb write_vk. Use noir-recursive target (Poseidon2-compatible, ZK).
  const vkOutDir = mkdtempSync(join(tmpdir(), "zkjwt-vk-"))
  try {
    console.log("   Deriving zkJWT verification key...")
    execSync(
      `bb write_vk -b ${zkJwtArtifactPath} -o ${vkOutDir} -t noir-recursive --output_format json`,
      { stdio: "inherit" },
    )

    // 3. Compute Poseidon2 hash matching bb's NativeVerificationKey::hash().
    //    bb uses plain Poseidon2(vk_fields) with sponge IV = `len << 64` and no
    //    domain separator. `poseidon2HashWithSeparator(vk, 115)` is WRONG here —
    //    it prepends 115 as an extra input field (116 total), which produces a
    //    totally different hash. The Noir-side `VKEY_HASH_SEP=115` global in
    //    paylink_email/main.nr is unused legacy code; the actual hash check
    //    lives inside `verify_proof_with_type` and uses bb's native VK hash.
    const vkJson = JSON.parse(readFs(join(vkOutDir, "vk.json"), "utf-8")) as { vk: string[] }
    if (!Array.isArray(vkJson.vk)) {
      throw new Error("refreshZkJwtVkeyHash: bb write_vk output missing 'vk' array")
    }
    const EXPECTED_VK_LENGTH = 115
    if (vkJson.vk.length !== EXPECTED_VK_LENGTH) {
      throw new Error(
        `refreshZkJwtVkeyHash: expected vk array length ${EXPECTED_VK_LENGTH}, got ${vkJson.vk.length}; ` +
          `zkJWT circuit shape may have changed and the recursive-verifier ABI needs review`,
      )
    }
    const vkFields = vkJson.vk.map((hex) => Fr.fromString(hex))
    const newHashFr = await poseidon2Hash(vkFields)
    const newHash = newHashFr.toString()

    // 3b. Refresh the committed binary vk that Check D hashes. It is the raw
    //     concatenation of the vk fields as 32-byte big-endian words (exactly
    //     what Fr.fromBuffer reads back), reconstructed from the SAME bb output
    //     used for the hash below — so the constant and this file derive from
    //     one source and can never disagree post-recompile. Without it a
    //     circuit change would refresh the constant but strand the committed
    //     vk, turning Check D red on a correct constant.
    const vkBinPath = resolve(zkJwtDir, "target/vk/vk")
    mkdirSync(dirname(vkBinPath), { recursive: true })
    writeAtomic(vkBinPath, Buffer.concat(vkFields.map((f) => f.toBuffer())))

    // 4. Write ZKJWT_VKEY_HASH into the marker-bounded auto-gen section of
    //    @obsidion/core/constants. moved the vkey hash out of the
    //    paylink_email bytecode (it is now a per-deposit note binding) into
    //    this constant, which the SDK supplies as the deposit `vkey_hash`.
    const constantsPath = resolve(repoRoot, "packages/core/src/constants/index.ts")
    const currentConstants = readFs(constantsPath, "utf-8")
    const { before, section, after } = splitAroundMarkedSection(
      currentConstants,
      ZKJWT_VKEY_HASH_BEGIN,
      ZKJWT_VKEY_HASH_END,
    )
    const oldHash = section.match(/ZKJWT_VKEY_HASH\s*=\s*"(0x[0-9a-fA-F]+)"/)?.[1] ?? "0x0"
    const newSection =
      ZKJWT_VKEY_HASH_BEGIN +
      "\n" +
      "// AUTO-GENERATED by packages/backend/src/deploy.ts (refreshZkJwtVkeyHash). The zkJWT\n" +
      "// circuit's verifying-key hash: plain Poseidon2 of the `bb write_vk` fields. PaylinkEmail\n" +
      "// .deposit binds it per paylink; the SDK reads it to supply the deposit\n" +
      "// `vkey_hash` arg. Kept in lockstep with circuits/zkJWT/target/vk/vk by Check D in\n" +
      "// packages/backend/scripts/check-paylink-freshness.ts. Do NOT edit by hand.\n" +
      `export const ZKJWT_VKEY_HASH = "${newHash}"\n` +
      ZKJWT_VKEY_HASH_END
    const newConstants = before + newSection + after
    if (newConstants === currentConstants) {
      console.log(`   ZKJWT_VKEY_HASH unchanged (${newHash}); constant rewrite skipped.`)
    } else {
      writeAtomic(constantsPath, newConstants)
      console.log(`   Wrote ZKJWT_VKEY_HASH ${oldHash} → ${newHash} in core/constants`)
    }
    return { oldHash, newHash, changed: oldHash !== newHash }
  } finally {
    rmSync(vkOutDir, { recursive: true, force: true })
  }
}

/**
 * Compile the given paylink contracts and return their class IDs.
 *
 * Shared core used by both `--recompilePaylinks` (offline) and the normal
 * deploy flow (Step H). Paylink class ids are a pure function of the Noir
 * source — no address is baked into the bytecode (the token, OIDC key
 * registry, and zkJWT vkey hash are all runtime per-deposit args), so this
 * just compiles and reads back the class ids.
 *
 * @param contractDirs - Which paylink contract dirs to compile (e.g. ["paylink_email", "paylink_direct"])
 */
async function compilePaylinks(contractDirs: string[]): Promise<PaylinkCompileResult> {
  const { readFileSync: readFs } = await import("fs")
  const { resolve } = await import("path")
  const { execSync } = await import("child_process")
  const { loadContractArtifact } = await import("@aztec/stdlib/abi")
  const { getContractClassFromArtifact } = await import("@aztec/stdlib/contract")
  const { fileURLToPath } = await import("url")
  const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

  // Compile contracts and collect class IDs.
  // Map contract dir → the camelCase key used in EXPECTED_PAYLINK_CLASS_IDS.
  // Enumerated rather than derived so an unmapped dir throws below instead of
  // silently producing a key that matches nothing.
  const CONTRACT_DIR_TO_NAME: Record<string, string> = {
    paylink_email: "paylinkEmail",
    paylink_direct: "paylinkDirect",
  }
  const classIds: Record<string, string> = {}

  for (const contractDir of contractDirs) {
    console.log(`   Compiling ${contractDir}...`)
    execSync(`bash ${repoRoot}/scripts/build_contracts.sh -c ${contractDir}`, {
      cwd: repoRoot,
      stdio: "inherit",
    })

    const contractName = CONTRACT_DIR_TO_NAME[contractDir]
    if (!contractName) {
      throw new Error(
        `compilePaylinks: unknown contract dir "${contractDir}". ` +
          `Add it to CONTRACT_DIR_TO_NAME to map it to the EXPECTED_PAYLINK_CLASS_IDS key.`,
      )
    }
    const pascalName = contractName[0].toUpperCase() + contractName.slice(1)
    const artifactJsonPath = resolve(
      repoRoot,
      `packages/contracts/src/artifacts/target/${contractDir}/${contractDir}-${pascalName}.json`,
    )

    const artifact = loadContractArtifact(JSON.parse(readFs(artifactJsonPath, "utf-8")))
    const contractClass = await getContractClassFromArtifact(artifact)
    const classId = contractClass.id.toString()
    classIds[contractName] = classId
    console.log(`   ${contractDir} class ID: ${classId}`)
  }

  return { classIds }
}

const PAYLINK_CLASS_IDS_BEGIN = "// ── BEGIN AUTO-GEN: contract class ids ──"
const PAYLINK_CLASS_IDS_END = "// ── END AUTO-GEN: contract class ids ──"

const ZKJWT_VKEY_HASH_BEGIN = "// ── BEGIN AUTO-GEN: zkjwt vkey hash ──"
const ZKJWT_VKEY_HASH_END = "// ── END AUTO-GEN: zkjwt vkey hash ──"

/**
 * Strict marker-based section splitter. Returns the substrings BEFORE the
 * begin marker, the section content (markers included), and AFTER the end
 * marker. Throws on:
 *   - missing or duplicate begin marker
 *   - missing or duplicate end marker
 *   - end marker preceding begin marker
 * — any of which means manual edits drifted the file out of the regenerator's
 * contract and a section rewrite would silently corrupt the file.
 */
function splitAroundMarkedSection(
  source: string,
  beginMarker: string,
  endMarker: string,
): { before: string; section: string; after: string } {
  const beginCount = source.split(beginMarker).length - 1
  const endCount = source.split(endMarker).length - 1
  if (beginCount !== 1) {
    throw new Error(
      `splitAroundMarkedSection: expected exactly one occurrence of "${beginMarker}", found ${beginCount}.`,
    )
  }
  if (endCount !== 1) {
    throw new Error(
      `splitAroundMarkedSection: expected exactly one occurrence of "${endMarker}", found ${endCount}.`,
    )
  }
  const beginIdx = source.indexOf(beginMarker)
  const endIdx = source.indexOf(endMarker)
  if (endIdx < beginIdx) {
    throw new Error(`splitAroundMarkedSection: "${endMarker}" precedes "${beginMarker}" in source.`)
  }
  const sectionEnd = endIdx + endMarker.length
  return {
    before: source.slice(0, beginIdx),
    section: source.slice(beginIdx, sectionEnd),
    after: source.slice(sectionEnd),
  }
}

interface PaylinkClassIdSnapshot {
  paylinks: Partial<Record<ContractName, string>>
  token: string
}

/**
 * Recompute the paylink + token class IDs from on-disk artifacts and rewrite
 * the marker-bounded auto-gen section in `packages/core/src/constants/index.ts`.
 *
 * This is the sole writer of `EXPECTED_PAYLINK_CLASS_IDS` /
 * `EXPECTED_TOKEN_CLASS_ID`. Consumers (PaylinkService.ts, email-registry,
 * mobile) import from `@obsidion/core/constants`.
 *
 * Preservation rule: when a paylink artifact is missing on disk (e.g. the
 * caller compiled only a subset), preserve the existing snapshot value from
 * the current `index.ts`. Throw only when both the artifact AND the prior
 * snapshot are missing — that combination means a fresh checkout has been
 * left without a class id for that paylink, which would crash consumers at
 * module load.
 */
async function refreshPaylinkClassIdSnapshot(): Promise<PaylinkClassIdSnapshot> {
  const {
    readFileSync: readFs,
    writeFileSync: writeFs,
    renameSync,
    unlinkSync,
    existsSync,
  } = await import("fs")
  const { resolve } = await import("path")
  const { loadContractArtifact } = await import("@aztec/stdlib/abi")
  const { getContractClassFromArtifact } = await import("@aztec/stdlib/contract")
  const { fileURLToPath } = await import("url")
  const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

  const PAYLINK_DIRS: Array<{ dir: string; pascal: string; key: ContractName }> = [
    { dir: "paylink_direct", pascal: "PaylinkDirect", key: "paylinkDirect" as ContractName },
    { dir: "paylink_email", pascal: "PaylinkEmail", key: "paylinkEmail" as ContractName },
  ]
  const TOKEN_ARTIFACT = resolve(
    repoRoot,
    "packages/contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
  )
  const constantsPath = resolve(repoRoot, "packages/core/src/constants/index.ts")

  const currentSource = readFs(constantsPath, "utf-8")
  const { before, section, after } = splitAroundMarkedSection(
    currentSource,
    PAYLINK_CLASS_IDS_BEGIN,
    PAYLINK_CLASS_IDS_END,
  )

  // Prior snapshot, used as a fallback when an artifact is missing on disk.
  // Use a permissive regex to extract values rather than parsing TS — the
  // section is hand-written by deploy.ts, so the format is stable enough.
  const extractFromSection = (key: string): string | undefined =>
    section.match(new RegExp(`${key}\\s*:\\s*"(0x[0-9a-fA-F]+)"`))?.[1]
  const extractTokenFromSection = (): string | undefined =>
    section.match(/EXPECTED_TOKEN_CLASS_ID\s*=\s*\n?\s*"(0x[0-9a-fA-F]+)"/)?.[1]

  // Compute per-paylink class IDs (preserving prior values where artifacts
  // are missing on disk).
  const paylinks: Partial<Record<ContractName, string>> = {}
  for (const { dir, pascal, key } of PAYLINK_DIRS) {
    const artifactPath = resolve(
      repoRoot,
      `packages/contracts/src/artifacts/target/${dir}/${dir}-${pascal}.json`,
    )
    if (existsSync(artifactPath)) {
      const artifact = loadContractArtifact(JSON.parse(readFs(artifactPath, "utf-8")))
      const classId = (await getContractClassFromArtifact(artifact)).id.toString()
      paylinks[key] = classId
    } else {
      const prior = extractFromSection(key)
      if (!prior) {
        throw new Error(
          `refreshPaylinkClassIdSnapshot: artifact for ${dir} not found at ${artifactPath} ` +
            `and no prior snapshot value exists for ${key}. Run a full deploy or recompile.`,
        )
      }
      console.log(`   ${dir}: artifact missing, preserving prior snapshot value`)
      paylinks[key] = prior
    }
  }

  // Compute token class ID (same preservation rule).
  let token: string
  if (existsSync(TOKEN_ARTIFACT)) {
    const tokenArtifact = loadContractArtifact(JSON.parse(readFs(TOKEN_ARTIFACT, "utf-8")))
    token = (await getContractClassFromArtifact(tokenArtifact)).id.toString()
  } else {
    const prior = extractTokenFromSection()
    if (!prior) {
      throw new Error(
        `refreshPaylinkClassIdSnapshot: oxide_token_contract artifact not found at ${TOKEN_ARTIFACT} ` +
          `and no prior EXPECTED_TOKEN_CLASS_ID exists. Run a full deploy or recompile.`,
      )
    }
    console.log(`   oxide_token_contract: artifact missing, preserving prior snapshot value`)
    token = prior
  }

  // Generate new section. Sort paylink keys alphabetically (matching the
  // initial layout) so reordering doesn't churn the diff.
  const sortedKeys: ContractName[] = (["paylinkDirect", "paylinkEmail"] as ContractName[]).filter(
    (k) => paylinks[k] !== undefined,
  )
  const paylinkLines = sortedKeys.map((k) => `  ${k}: "${paylinks[k]}",`).join("\n")
  const newSection =
    PAYLINK_CLASS_IDS_BEGIN +
    "\n" +
    "// AUTO-GENERATED by packages/backend/src/deploy.ts. Do NOT add imports or\n" +
    "// runtime computation inside this section — the regenerator rewrites it\n" +
    "// verbatim and only inert literals survive. Refresh via\n" +
    "// `pnpm tsx packages/backend/scripts/deploy.ts --network testnet\n" +
    "// --version <v> --recompilePaylinks` (class ids change only when the\n" +
    "// paylink Noir source changes).\n" +
    "\n" +
    "export const EXPECTED_PAYLINK_CLASS_IDS: Partial<Record<ContractName, string>> = {\n" +
    paylinkLines +
    "\n}\n" +
    "\n" +
    "export const EXPECTED_TOKEN_CLASS_ID =\n" +
    `  "${token}"\n` +
    PAYLINK_CLASS_IDS_END

  const newSource = before + newSection + after
  if (newSource === currentSource) {
    console.log(`   Paylink class id snapshot unchanged; no rewrite needed.`)
  } else {
    const tmpPath = `${constantsPath}.tmp-${process.pid}`
    try {
      writeFs(tmpPath, newSource)
      renameSync(tmpPath, constantsPath)
    } catch (err) {
      try {
        unlinkSync(tmpPath)
      } catch {}
      throw err
    }
    console.log(`   Refreshed paylink class id snapshot in ${constantsPath}`)
  }

  return { paylinks, token }
}

/**
 * Recompile all paylink contracts offline. No registry, wallet, PXE, or
 * on-chain transactions needed — class ids are a pure function of the Noir
 * source, so a token/registry redeploy never changes them.
 */
async function recompilePaylinksOffline(options: DeployOptions): Promise<DeploymentSummary> {
  const { network, version } = options

  console.log(`\n🔄 Recompiling paylink contracts for ${network}...`)

  // Refresh chain:
  //   1. refreshZkJwtVkeyHash() — regenerate the ZKJWT_VKEY_HASH constant +
  //      committed vk. Not baked into bytecode, but the email deposit sources
  //      its vkey_hash from the constant, so it must stay fresh (Check D).
  //   2. compilePaylinks(allPaylinks) — compile and read back class ids.
  //   3. refreshPaylinkClassIdSnapshot() — write the auto-gen section in core.
  // Skipping step 3 means consumers (mobile, email-registry) keep asserting
  // against the prior class-id snapshot.
  await refreshZkJwtVkeyHash()
  const allPaylinks = ["paylink_email", "paylink_direct"]
  const { classIds } = await compilePaylinks(allPaylinks)
  await refreshPaylinkClassIdSnapshot()

  console.log(`\n✅ Paylink recompilation complete. No on-chain transactions sent.`)
  console.log(`   Classes are assumed to already be registered on-chain.`)

  return {
    network,
    version,
    adminAccount: "",
    results: Object.entries(classIds).map(([name, classId]) => ({
      contractName: name as DeployableContract,
      address: classId,
      artifactHash: "",
      skipped: false,
    })),
    errors: [],
  }
}

// ─────────────────────────────────────────────────────────────
// Main Deployment Function
// ─────────────────────────────────────────────────────────────

/**
 * Deploy contracts to Aztec network
 *
 * @param options - Deployment configuration
 * @returns Summary of all deployments
 *
 * @example
 * // Full sandbox deployment
 * await deployContracts({ network: Network.SANDBOX, version: "0.6.0" })
 *
 * @example
 * // Partial testnet deployment (OIDC key registry only)
 * await deployContracts({
 *   network: Network.TESTNET,
 *   version: "0.6.0",
 *   includes: ["oidcKeyRegistry"],
 *   adminSecretKey: Fr.fromString("0x..."),
 * })
 */
export async function deployContracts(options: DeployOptions): Promise<DeploymentSummary> {
  // Early return: recompile paylinks offline (no wallet/PXE/on-chain)
  if (options.recompilePaylinks) {
    return recompilePaylinksOffline(options)
  }

  // Validate operator input BEFORE any side effects (wallet/PXE creation,
  // admin registry writes, FPC deploys). The only deployable token is the
  // consolidated assertedToken — "--tokens USDC" must abort the whole run
  // here, not midway through Step F with earlier steps already applied.
  const KNOWN_TOKEN_NAMES = new Set(["assertedtoken"])
  for (const t of options.deployTokens ?? []) {
    if (!KNOWN_TOKEN_NAMES.has(t.toLowerCase())) {
      throw new Error(
        `Unknown token "${t}" in --tokens. The only deployable token is "assertedToken" ` +
          `(the consolidated bridge/token contract; the legacy "USDC" identity was removed).`,
      )
    }
  }

  // Token deployment is SANDBOX-ONLY. On testnet+ the token (assertedToken)
  // is oxide-deployed: the runtime reads it from oxide's env-registry
  // manifest and the registry file's slot is kept fresh by sync-from-oxide
  // (`pnpm sync` in packages/backend/address-registry). Any token flag on a
  // shared network is operator error — fail loudly before any side effects.
  if (options.network !== Network.SANDBOX) {
    const tokenFlags: string[] = []
    if (options.deployLocalTokens) tokenFlags.push("--deployTokens")
    if (options.deployTokens?.length) tokenFlags.push("--tokens")
    if (options.tokenAddresses?.assertedToken) tokenFlags.push("tokenAddresses.assertedToken")
    if (options.includes?.includes(DEFAULT_CONTRACTS.assertedToken as DeployableContract)) {
      tokenFlags.push("--includes assertedToken")
    }
    if (tokenFlags.length > 0) {
      throw new Error(
        `Token deployment is sandbox-only (got ${tokenFlags.join(", ")} on "${
          options.network
        }"). ` +
          `On testnet+ the assertedToken is oxide-deployed; refresh the registry slot with ` +
          `\`pnpm sync\` in packages/backend/address-registry instead.`,
      )
    }
  }

  const { network, version } = options

  // Get network-specific defaults
  const networkDefaults = NETWORK_DEFAULTS[network]

  const nodeUrl = options.nodeUrl ?? networkDefaults.nodeUrl
  const l1RpcUrl = options.l1RpcUrl ?? networkDefaults.l1RpcUrl
  const l1ChainId = options.l1ChainId ?? networkDefaults.l1ChainId

  const DEFAULT_FEE_JUICE_AMOUNT = 1000n * 10n ** 18n
  const DEFAULT_FEE_JUICE_MIN_BALANCE = 100n * 10n ** 18n
  /**
   * Funding amounts, most specific first: the per-FPC env override, then `--feeJuiceAmount`, then
   * the default. Every leg resolves through here so one flag can size a whole deploy.
   */
  const resolveFeeJuiceAmount = (envKey: string): bigint =>
    process.env[envKey]
      ? BigInt(process.env[envKey])
      : options.feeJuiceAmount ?? DEFAULT_FEE_JUICE_AMOUNT
  const resolveFeeJuiceMinBalance = (envKey: string): bigint =>
    process.env[envKey] ? BigInt(process.env[envKey]) : DEFAULT_FEE_JUICE_MIN_BALANCE
  /**
   * A reserve funded below its own top-up threshold never reaches it, so every later run bridges
   * again — a slow leak that reads as normal operation. Refuse up front instead.
   */
  const assertFundingSized = (label: string, amountEnv: string, minEnv: string): void => {
    const amount = resolveFeeJuiceAmount(amountEnv)
    const minBalance = resolveFeeJuiceMinBalance(minEnv)
    if (amount < minBalance) {
      throw new Error(
        `${label} fee-juice amount (${amount}) is below its top-up threshold (${minBalance}), so ` +
          `every run would bridge again. Raise the amount or lower ${minEnv}.`,
      )
    }
  }

  // Sandbox amounts are pinned to the portal's mint amount, so there is nothing to size there.
  if (network !== Network.SANDBOX) {
    if (options.feeJuiceAmount !== undefined) {
      console.log(`   Fee-juice per reserve: ${options.feeJuiceAmount} (env overrides still win)`)
    }
    assertFundingSized("PasswordFPC", "PASSWORD_FPC_FEE_JUICE_AMOUNT", "PASSWORD_FPC_MIN_BALANCE")
    assertFundingSized("sponsorFPC", "SPONSOR_FPC_FEE_JUICE_AMOUNT", "SPONSOR_FPC_MIN_BALANCE")
    assertFundingSized("ObsidionFPC", "OBSIDION_FPC_FEE_JUICE_AMOUNT", "OBSIDION_FPC_MIN_BALANCE")
    assertFundingSized("ClaimFPC", "CLAIM_FPC_FEE_JUICE_AMOUNT", "CLAIM_FPC_MIN_BALANCE")
  }

  if (!nodeUrl) {
    throw new Error(
      `Aztec node URL is not configured for network=${network}. Pass --nodeUrl — mainnet has no ` +
        `default node until oxide's mainnet deployment is live.`,
    )
  }

  if (!l1RpcUrl) {
    const envVar =
      network === Network.MAINNET
        ? "L1_RPC_URL_MAINNET"
        : network === Network.TESTNET
        ? "L1_RPC_URL_TESTNET"
        : "L1_RPC_URL"
    throw new Error(
      `L1 RPC URL is not configured for network=${network}. Set ${envVar} in env (or pass ` +
        `--l1RpcUrl). Mainnet has no public fallback — provide your own private endpoint. ` +
        `Alchemy/Infura URLs carry private API keys and must not be hardcoded.`,
    )
  }
  if (!nodeUrl) {
    throw new Error(
      `Aztec node URL is not configured for network=${network}. Set NODE_URL_MAINNET in env ` +
        `(or pass --nodeUrl) — a mainnet deploy must not fall back to the localhost node.`,
    )
  }
  const registryPath = options.registryPath ?? DEFAULT_REGISTRY_PATH
  const timeout = options.timeout ?? (network === Network.SANDBOX ? undefined : TESTNET_TIMEOUT)

  // Network-specific env vars for email configuration. Three-way so a mainnet
  // deploy doesn't register against the testnet email registry / Google client;
  // the generic (unsuffixed) vars remain the final fallback for any network.
  const googleClientId =
    options.googleClientId ??
    (network === Network.SANDBOX
      ? process.env.GOOGLE_CLIENT_ID_SANDBOX
      : network === Network.MAINNET
      ? process.env.GOOGLE_CLIENT_ID_MAINNET
      : process.env.GOOGLE_CLIENT_ID_TESTNET) ??
    process.env.GOOGLE_CLIENT_ID

  const emailRegistryUrl =
    options.emailRegistryUrl ??
    (network === Network.SANDBOX
      ? process.env.EMAIL_REGISTRY_URL_SANDBOX
      : network === Network.MAINNET
      ? process.env.EMAIL_REGISTRY_URL_MAINNET
      : process.env.EMAIL_REGISTRY_URL_TESTNET) ??
    process.env.EMAIL_REGISTRY_URL ??
    EMAIL_REGISTRY_URL

  // Mainnet defaults both on so a bare `run:deploy:mainnet` resolves the locally
  // compiled artifacts with no artifact env to configure. An explicit env value
  // (including "false") always wins; testnet/sandbox keep the explicit opt-in.
  const artifactDefault = network === Network.MAINNET
  const useHardcodedArtifact = process.env.USE_HARDCODED_ARTIFACT
    ? process.env.USE_HARDCODED_ARTIFACT === "true"
    : artifactDefault
  const useLocalArtifactForToken = process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN
    ? process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN === "true"
    : artifactDefault

  console.log(`\n🚀 Starting deployment to ${network}...`)
  console.log(`   Version: ${version}`)
  console.log(`   Node URL: ${nodeUrl}`)

  const results: DeploymentResult[] = []
  const errors: Array<{ contractName: string; error: string }> = []

  // ─────────────────────────────────────────────────────────────
  // A. Initialization
  // ─────────────────────────────────────────────────────────────

  logStep("A", "Initializing...")

  // Create Aztec node and wallet
  const node = createAztecNodeClient(nodeUrl)
  const nodeInfo = await node.getNodeInfo()
  // Trust the connected node's proof policy. Stock sandbox advertises simulated proofs; the
  // migration harness's v5 node verifies real proofs even though the deploy network is "sandbox".
  const proverEnabled =
    nodeInfo.realProofs || network !== Network.SANDBOX || process.env.PROVER_ENABLED === "true"
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })
  // Mainnet gates the drainable SponsorFPC out, so pre-D3 mainnet txs pay admin-direct;
  // the D3 postlude then activates the PasswordFPC payer and turns this off. testnet/sandbox
  // keep the fail-loud "SponsorFPC not set" guard (a missing SponsorFPC there is an error,
  // not the intended state).
  wallet.setAllowDirectFeeJuice(network === Network.MAINNET)
  console.log(`   Connected to Aztec node (prover: ${proverEnabled ? "enabled" : "disabled"})`)

  // Create ContractService with in-memory storage
  const storage = new NodeContractServiceStorage(version, network)
  // addressRegistryURL: "" — deploy's local registry file is the source of truth;
  // the service must never auto-fetch from a remote registry mid-deploy (stale
  // addresses from a prior chain version would get loaded and mistaken for
  // "already deployed").
  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    network,
    { useHardcodedArtifact, useLocalArtifactForToken },
    "",
  )

  // Load existing addresses from registry
  await loadRegistryIntoContractService(contractService, registryPath, version, network)

  // Create FPC deployer early
  const fpcDeployer = new FPCDeployer(wallet, contractService)

  // ─────────────────────────────────────────────────────────────
  // B. L1 client + bridge handler
  // ─────────────────────────────────────────────────────────────
  //
  // The bridge handler funds FPC reserves only (Steps D1 / D2 / D5 and the D3 top-up).
  // The admin is never one of them — funding it, which only a chain without a live
  // PasswordFPC needs, is a manual `bridge:fee-juice` step.

  logStep("B", "Setting up L1 client + fee-juice bridge...", "🔗")

  const l1PrivateKey = process.env.L1_PRIVATE_KEY
  if (network !== Network.SANDBOX && !options.l1Clients && !options.l1Mnemonic && !l1PrivateKey) {
    throw new Error(
      "L1 configuration (l1Clients, l1Mnemonic, or L1_PRIVATE_KEY env) required for testnet/mainnet",
    )
  }
  let l1Client = options.l1Clients
  if (!l1Client) {
    const useL1PrivateKey = network !== Network.SANDBOX && l1PrivateKey
    if (useL1PrivateKey) {
      const key = l1PrivateKey.startsWith("0x") ? l1PrivateKey : `0x${l1PrivateKey}`
      l1Client = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
        key as `0x${string}`,
        l1RpcUrl,
        l1ChainId,
      )
    } else {
      // Anvil mnemonic is sandbox-only.
      const mnemonic =
        options.l1Mnemonic || (network === Network.SANDBOX ? ANVIL_TEST_MNEMONIC : undefined)
      if (!mnemonic) {
        throw new Error(
          `L1 signer not configured for network=${network}. Provide L1_PRIVATE_KEY or ` +
            `--l1Mnemonic. The Anvil test mnemonic is only valid for sandbox.`,
        )
      }
      l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
        mnemonic,
        options.l1HdIndex || 0,
        l1RpcUrl,
        l1ChainId,
      )
    }
  }
  const bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId)
  const sandboxBootstrapPaymentMethod =
    network === Network.SANDBOX
      ? await fpcDeployer.registerAndGetExistingSponsoredFPC(undefined, {
          useTestnetArtifact: false,
        })
      : undefined
  // Testnet genesis: Aztec's SponsoredFPC (via --sponsoredFpcAddress) pays the admin deploy AND
  // Step D1, since the freshly deployed admin holds no fee juice and nothing bridges to it.
  // Resolved once here so both consumers share it. Mainnet has no sponsored FPC.
  const bootstrapPaymentMethod =
    network !== Network.SANDBOX && options.sponsoredFpcAddress
      ? await fpcDeployer.registerAndGetExistingSponsoredFPC(options.sponsoredFpcAddress)
      : undefined

  // ─────────────────────────────────────────────────────────────
  // C. Admin Account Setup (self-bootstrap, no external FPC)
  // ─────────────────────────────────────────────────────────────

  logStep("C", "Setting up admin account...", "👤")

  const adminSalt = options.adminSalt ?? Fr.ONE

  // ADMIN_SECRET_KEY must come from env; we won't auto-generate (leaks to logs).
  if (!options.adminSecretKey && !process.env.ADMIN_SECRET_KEY) {
    throw new Error(
      "ADMIN_SECRET_KEY is required. Generate one out-of-band (e.g. `openssl rand -hex 32`) " +
        "and provide it via env or the configured secret manager.",
    )
  }

  const adminSecretKey = options.adminSecretKey ?? Fr.fromString(process.env.ADMIN_SECRET_KEY!)

  const { adminAccount, adminAddress } = await bootstrapAdminAccount(
    wallet,
    adminSecretKey,
    adminSalt,
    options.adminSigningKey,
    network === Network.SANDBOX
      ? async () => sandboxBootstrapPaymentMethod!
      : bootstrapPaymentMethod
      ? async () => bootstrapPaymentMethod
      : undefined,
  )
  console.log(`   Admin account: ${adminAddress.toString()}`)

  /**
   * Read the reserve back off-chain after funding it. A bridge that lands at the wrong address, or
   * a claim that silently no-ops, otherwise shows up much later as a fee failure on an unrelated
   * step. `floor` is the caller's expectation minus whatever the FPC may have spent paying for its
   * own deployment.
   */
  const assertReserveFunded = async (
    label: string,
    fpcAddress: AztecAddress,
    floor: bigint,
  ): Promise<void> => {
    const balance = await bridgeHandler.getL2Balance(fpcAddress, adminAddress)
    console.log(`   ${label} reserve verified: ${balance} fee juice (expected >= ${floor})`)
    if (balance < floor) {
      throw new Error(
        `${label} reserve is ${balance} but at least ${floor} was expected at ` +
          `${fpcAddress.toString()}. The bridge or claim did not land.`,
      )
    }
  }

  // Save admin account to registry
  const adminArtifactHash = (await computeArtifactHash(SchnorrAccountContractArtifact)).toString()
  saveDeploymentProgress("adminAccount", adminAddress.toString(), adminArtifactHash, options)

  // If our sponsorFPC was previously deployed (registry has it), hydrate it on
  // the wallet so downstream `getDefaultSendOptions` returns
  // ObsidionFeeJuicePaymentMethod(sponsorFPC). Without this, partial re-deploys
  // (e.g. `--includes assertedToken,oidcKeyRegistry`) that skip Step D1 would leave the
  // wallet thinking it has no fee payer and throw on every downstream tx.
  // Mainnet has no sponsorFPC by decision (drainable): never hydrate one there, even
  // from a stale/poisoned registry entry — post-D3 fee payment must stay on PasswordFPC.
  const existingSponsorFPC =
    network === Network.MAINNET
      ? null
      : await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (existingSponsorFPC) {
    try {
      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
      const instance = await wallet.node.getContract(existingSponsorFPC)
      if (instance) {
        await wallet.pxe.registerContractClass(artifact)
        await wallet.pxe.registerContract(instance)
        wallet.setOwnSponsorFPCAddress(existingSponsorFPC)
        console.log(`   Using existing sponsorFPC at ${existingSponsorFPC.toString()}`)
      }
    } catch (err) {
      console.warn(`   Could not hydrate existing sponsorFPC: ${err}`)
    }
  }

  // If ownSponsorFPCAddress is set, subsequent txs default to
  // ObsidionFeeJuicePaymentMethod(sponsorFPC) via `wallet.getDefaultSendOptions`.
  // Otherwise (first-ever deploy), Step D1 below will deploy + fund sponsorFPC
  // and set ownSponsorFPCAddress at its end. Between Step C and that point, the
  // explicit bootstrap payer (testnet genesis) covers the sends; without one,
  // `{ from: adminAddress }` flows through to BaseWallet.completeFeeOptions,
  // which defaults the account entrypoint to PREEXISTING_FEE_JUICE (admin pays
  // from its own FJ balance — the mainnet pre-D3 window).
  let feePaymentMethod: FeePaymentMethod | undefined = bootstrapPaymentMethod

  // Shared FPC infrastructure (used by Steps D1, D5 and D7, reuses bridgeHandler above)
  let fpcManager: FPCManager | undefined

  // ─────────────────────────────────────────────────────────────
  // D1. Sponsored FPC Deployment (Both sandbox and testnet)
  // ─────────────────────────────────────────────────────────────

  // Deploy our own FPC on sandbox/testnet so ObsidionFeeJuicePaymentMethod works there.
  // Mainnet gates it out in code (decision 2026-07-28: unconditional sponsorship makes it
  // drainable, and its reserve would be real money) — not merely by runbook --includes.
  const shouldDeployOurFPC = shouldDeploy("sponsorFPC", options) && network !== Network.MAINNET

  if (!shouldDeployOurFPC) {
    logSkip(
      "D1",
      network === Network.MAINNET && shouldDeploy("sponsorFPC", options)
        ? "Sponsored FPC — skipping (mainnet: gated out in code, decision 2026-07-28)"
        : "Sponsored FPC — skipping (not in scope)",
    )
  }
  if (shouldDeployOurFPC) {
    const existingFPCInRegistry = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.sponsorFPC,
    )

    // Check if FPC actually exists on-chain (registry might have stale address after sandbox restart)
    let fpcExistsOnChain = false
    if (existingFPCInRegistry) {
      try {
        const instance = await node.getContract(existingFPCInRegistry)
        fpcExistsOnChain = instance !== undefined
      } catch {
        fpcExistsOnChain = false
      }
    }

    // A toolchain bump recompiles the artifact and with it the deployed contract
    // class id, leaving PXE with no artifact for the on-chain instance. It then
    // can't act as fee payer, and every later FPC deploy that pays through it dies
    // on "No artifact registered for contract class". Off sandbox the fix is to
    // redeploy — the same rule Steps D2/D5 already apply to their own FPCs.
    // Requires a recorded hash, so a registry predating hash-stamping still skips.
    let sponsorFPCArtifactStale = false
    if (existingFPCInRegistry && fpcExistsOnChain && network !== Network.SANDBOX) {
      const savedHash = getSavedArtifactHash(DEFAULT_CONTRACTS.sponsorFPC, options)
      if (savedHash) {
        const currentHash = (
          await computeArtifactHash(
            await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC),
          )
        ).toString()
        sponsorFPCArtifactStale = savedHash !== currentHash
      }
    }

    // NOTE: --force does NOT affect sponsorFPC because:
    // - Sandbox has limited fee juice supply for minting (one-time only)
    // - Redeploying sponsorFPC requires fresh fee juice bridging which will fail
    // If you need to deploy a modified sponsorFPC, restart the sandbox and redeploy everything.
    // A stale artifact is exempt: skipping there leaves the tier unable to deploy
    // any FPC at all, so it takes the deploy branch below regardless of --force.
    if (
      existingFPCInRegistry &&
      fpcExistsOnChain &&
      options.forceRedeploy &&
      !sponsorFPCArtifactStale
    ) {
      logStep("D1", `Sponsored FPC already exists at ${existingFPCInRegistry}`)
      console.log(`   ⚠️  --force flag is ignored for sponsorFPC.`)
      console.log(`   ⚠️  Reason: Fee juice minting has limited supply per sandbox instance.`)
      console.log(
        `   ⚠️  To deploy a modified sponsorFPC, restart the sandbox and redeploy everything.`,
      )
      results.push({
        contractName: "sponsorFPC",
        address: existingFPCInRegistry.toString(),
        artifactHash: "",
        skipped: true,
        reason: "Force redeploy not supported for sponsorFPC",
      })
      // Still set the existing FPC on wallet
      wallet.setOwnSponsorFPCAddress(existingFPCInRegistry)
      feePaymentMethod = undefined
    } else if (!existingFPCInRegistry || !fpcExistsOnChain || sponsorFPCArtifactStale) {
      // Deploy if: no registry entry, registry has a stale address (sandbox was
      // restarted), or the compiled artifact no longer matches what was deployed.
      if (sponsorFPCArtifactStale) {
        logStep(
          "D1",
          `Sponsored FPC artifact changed for ${existingFPCInRegistry}; deploying fresh instance...`,
        )
      } else if (existingFPCInRegistry && !fpcExistsOnChain) {
        logStep("D1", `Sponsored FPC in registry (${existingFPCInRegistry}) not found on-chain`)
        console.log(`   📝 Sandbox was likely restarted. Deploying fresh FPC...`)
      } else {
        logStep("D1", "Deploying Sponsored FPC...")
      }

      try {
        // l1Client + bridgeHandler were created in Step B (hoisted for admin bootstrap reuse)
        fpcManager = new FPCManager(
          wallet,
          fpcDeployer,
          bridgeHandler,
          adminAccount,
          contractService,
        )

        const ourFPC =
          network === Network.SANDBOX
            ? await fpcManager.deploySponsoredFPC(
                await createSendOptions(wallet, adminAddress, sandboxBootstrapPaymentMethod),
              )
            : await fpcManager.deploySponsoredFPCWithFunding({
                network,
                existingSponsoredPaymentMethod: feePaymentMethod,
                bridgeTimeoutSeconds: 600,
              })

        // Set our FPC on wallet - subsequent operations will use wallet's default
        // (ObsidionFeeJuicePaymentMethod via getDefaultSendOptions)
        wallet.setOwnSponsorFPCAddress(ourFPC.address)
        // Sandbox uses the canonical SponsoredFPC only as the deploy-time payer;
        // the registry still points at our custom sponsorFPC for app parity.
        feePaymentMethod = network === Network.SANDBOX ? sandboxBootstrapPaymentMethod : undefined

        const sponsorFPCArtifact = await contractService.getArtifactForContract(
          DEFAULT_CONTRACTS.sponsorFPC,
        )
        const artifactHash = (await computeArtifactHash(sponsorFPCArtifact)).toString()

        saveDeploymentProgress(
          DEFAULT_CONTRACTS.sponsorFPC,
          ourFPC.address.toString(),
          artifactHash,
          options,
        )

        results.push({
          contractName: DEFAULT_CONTRACTS.sponsorFPC,
          address: ourFPC.address.toString(),
          artifactHash,
          skipped: false,
        })

        console.log(`   ✅ Sponsored FPC deployed at: ${ourFPC.address.toString()}`)
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ Failed to deploy Sponsored FPC: ${errorMsg}`)
        errors.push({ contractName: "sponsorFPC", error: errorMsg })
        // Deploy can succeed while bridge/claim fails — persist the on-chain address
        // so the next run hydrates it and fund-if-empty can finish funding.
        if (fpcManager) {
          try {
            const partialAddr = fpcManager.getSponsoredFPCAddress()
            const sponsorFPCArtifact = await contractService.getArtifactForContract(
              DEFAULT_CONTRACTS.sponsorFPC,
            )
            const artifactHash = (await computeArtifactHash(sponsorFPCArtifact)).toString()
            saveDeploymentProgress(
              DEFAULT_CONTRACTS.sponsorFPC,
              partialAddr.toString(),
              artifactHash,
              options,
            )
            wallet.setOwnSponsorFPCAddress(partialAddr)
            console.log(
              `   📝 Saved sponsorFPC at ${partialAddr.toString()} (funding incomplete; will retry on next run)`,
            )
          } catch {
            // Deploy itself failed — nothing to persist
          }
        }
      }
    } else {
      // existingFPCInRegistry && fpcExistsOnChain && !forceRedeploy
      logSkip("D1", `Sponsored FPC already exists at ${existingFPCInRegistry}, skipping...`)
      results.push({
        contractName: "sponsorFPC",
        address: existingFPCInRegistry.toString(),
        artifactHash: "",
        skipped: true,
        reason: "Already deployed",
      })
      // Set the existing FPC on wallet
      wallet.setOwnSponsorFPCAddress(existingFPCInRegistry)
      feePaymentMethod = undefined
    }
  }

  // Check-and-fund: sandbox never bridges at deploy, and the already-deployed skip
  // path funds nothing either. Testnet can also land here after a deploy-succeeded /
  // fund-failed partial run. Without a balance, app txs fail with "Insufficient fee
  // payer balance".
  {
    const fpcToFund = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    if (fpcToFund && network !== Network.MAINNET) {
      logStep("D1", "sponsorFPC reserve check (funds if empty)...")
      try {
        if (network === Network.SANDBOX) {
          if (!sandboxBootstrapPaymentMethod) {
            throw new Error("sandboxBootstrapPaymentMethod required to fund sponsorFPC on sandbox")
          }
          const { ensureSponsorFpcFunded } = await import("./ensureSponsorFpcFunded.js")
          await ensureSponsorFpcFunded({
            wallet,
            from: adminAccount,
            paymentMethod: sandboxBootstrapPaymentMethod,
            sponsorFpcAddress: fpcToFund,
            l1RpcUrl,
          })
        } else {
          // Testnet: wall-clock wait (no block-advancer). Claim must pay from admin FJ —
          // clear ownSponsor + allow direct FJ so the empty FPC isn't used as fee payer.
          const feeJuiceAmount = resolveFeeJuiceAmount("SPONSOR_FPC_FEE_JUICE_AMOUNT")
          const minBalance = resolveFeeJuiceMinBalance("SPONSOR_FPC_MIN_BALANCE")
          const existing = await bridgeHandler.getL2Balance(fpcToFund, adminAddress)
          if (existing >= minBalance) {
            console.log(`   sponsorFPC fee-juice balance ${existing} — no funding needed`)
          } else {
            console.log(
              `   sponsorFPC balance ${existing} below ${minBalance} — bridging ${feeJuiceAmount} fee juice...`,
            )
            wallet.setOwnSponsorFPCAddress(null)
            wallet.setAllowDirectFeeJuice(true)
            try {
              await bridgeHandler.bridgeAndClaim(
                feeJuiceAmount,
                fpcToFund,
                adminAddress,
                false,
                600,
                undefined,
                undefined,
              )
            } finally {
              wallet.setAllowDirectFeeJuice(false)
              wallet.setOwnSponsorFPCAddress(fpcToFund)
            }
            await assertReserveFunded("sponsorFPC", fpcToFund, existing + feeJuiceAmount)
          }
        }
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ sponsorFPC funding check failed: ${errorMsg}`)
        errors.push({ contractName: "sponsorFPC:funding", error: errorMsg })
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // D2. PasswordFPC Deployment (testnet+ — sandbox deploys don't
  // carry FPC_PASSWORD, except under the PASSWORD_FPC_ON_SANDBOX
  // rehearsal flag, which runs the full mainnet-shaped fee flow
  // on a local sandbox)
  // ─────────────────────────────────────────────────────────────

  const passwordFpcOnSandbox = process.env.PASSWORD_FPC_ON_SANDBOX === "true"
  // Fixed by default: the deploy derives its address from this, so a run that fails after the
  // bridge landed is recovered by re-running to the same address. Override to redeploy against an
  // unchanged artifact (rotating FPC_PASSWORD), which would otherwise collide with the live
  // instance — an artifact change moves the address on its own.
  const passwordFpcSalt = process.env.PASSWORD_FPC_SALT
    ? Fr.fromString(process.env.PASSWORD_FPC_SALT)
    : Fr.ONE
  const shouldDeployPasswordFPC =
    shouldDeploy(DEFAULT_CONTRACTS.passwordFPC, options) &&
    (network !== Network.SANDBOX || passwordFpcOnSandbox)

  if (!shouldDeployPasswordFPC) {
    logSkip(
      "D2",
      shouldDeploy(DEFAULT_CONTRACTS.passwordFPC, options)
        ? "PasswordFPC — skipping (sandbox without PASSWORD_FPC_ON_SANDBOX)"
        : "PasswordFPC — skipping (not in scope)",
    )
  }
  if (shouldDeployPasswordFPC) {
    const existingPasswordFPC = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.passwordFPC,
    )
    const passwordFPCArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.passwordFPC,
    )
    const currentPasswordFPCArtifactHash = (
      await computeArtifactHash(passwordFPCArtifact)
    ).toString()
    const savedPasswordFPCArtifactHash = getSavedArtifactHash(
      DEFAULT_CONTRACTS.passwordFPC,
      options,
    )
    const passwordFPCArtifactMatches =
      savedPasswordFPCArtifactHash === currentPasswordFPCArtifactHash

    let passwordFpcExistsOnChain = false
    if (existingPasswordFPC) {
      try {
        const instance = await node.getContract(existingPasswordFPC)
        passwordFpcExistsOnChain = instance !== undefined
      } catch {
        passwordFpcExistsOnChain = false
      }
    }

    if (
      existingPasswordFPC &&
      passwordFpcExistsOnChain &&
      !options.forceRedeploy &&
      passwordFPCArtifactMatches
    ) {
      logSkip("D2", `PasswordFPC already exists at ${existingPasswordFPC}, skipping...`)
      // NOTE: artifact-hash idempotency does NOT detect a changed FPC_PASSWORD (the password is
      // an immutable constructor arg, not part of the artifact). If the secret was rotated,
      // redeploy with --force plus a fresh PASSWORD_FPC_SALT (the unchanged address would
      // otherwise collide with the live instance); otherwise the on-chain password will diverge
      // from consumers'.
      results.push({
        contractName: DEFAULT_CONTRACTS.passwordFPC,
        address: existingPasswordFPC.toString(),
        artifactHash: "",
        skipped: true,
        reason: "Already deployed",
      })
    } else {
      if (existingPasswordFPC && passwordFpcExistsOnChain && !passwordFPCArtifactMatches) {
        logStep(
          "D2",
          `PasswordFPC artifact changed for ${existingPasswordFPC}; deploying fresh instance...`,
        )
      } else if (existingPasswordFPC && !passwordFpcExistsOnChain) {
        logStep("D2", `PasswordFPC in registry (${existingPasswordFPC}) not found on-chain`)
        console.log(`   📝 Deploying fresh PasswordFPC...`)
      } else {
        logStep("D2", "Deploying PasswordFPC...")
      }

      try {
        // Fail closed: never deploy against a missing / "REPLACE" / invalid password.
        const password = assertFpcPassword()

        if (!fpcManager) {
          fpcManager = new FPCManager(
            wallet,
            fpcDeployer,
            bridgeHandler,
            adminAccount,
            contractService,
          )
        }

        // Every network deploys the FPC the same way: it funds itself. `constructor_and_pay`
        // nominates the not-yet-deployed FPC as fee payer and leaves setup open, and a claim
        // batched behind the deployment credits the reserve from juice bridged to the derived
        // address before the fee settles. The sender only signs.
        //
        // Uniform on purpose — an existing payer (testnet's sponsorFPC) could cover the deploy,
        // but then testnet would never exercise the one path mainnet's launch depends on, and the
        // new instance would still need a separate funding leg afterwards. Self-funding is one tx
        // for both, and its failures surface on testnet instead of on mainnet.
        //
        // The address is persisted before the postlude runs, so a crash leaves a registry entry
        // the next run heals rather than an orphaned instance it redeploys over.
        const passwordFPC = await fpcDeployer.deployPasswordFPCSelfFunded({
          admin: adminAddress,
          sender: adminAddress,
          password,
          salt: passwordFpcSalt,
          gasSettings: await createDeploymentGasSettings(wallet, 2),
          bridge: async (fpcAddress) => {
            const bridgeResult = await bridgeHandler.bridge(
              resolveFeeJuiceAmount("PASSWORD_FPC_FEE_JUICE_AMOUNT"),
              fpcAddress,
              network !== Network.MAINNET,
              600,
              network === Network.SANDBOX ? adminAccount : undefined,
            )
            // The salt is fixed, so a re-run redeploys to the same address and this message stays
            // claimable there rather than being stranded.
            console.log(
              `   ⚠️  Bridge landed. If the deploy fails, re-run, then claim it with:\n` +
                `   pnpm bridge:fee-juice -n ${network} --recipient ${fpcAddress.toString()} ` +
                `--claimPayer passwordFpc --passwordFpcAddress ${fpcAddress.toString()} ` +
                `--claimOnly '${JSON.stringify({
                  claimAmount: bridgeResult.claimAmount.toString(),
                  claimSecret: bridgeResult.claimSecret.toString(),
                  messageHash: bridgeResult.messageHash,
                  messageLeafIndex: bridgeResult.messageLeafIndex.toString(),
                })}'`,
            )
            return bridgeResult
          },
        })

        saveDeploymentProgress(
          DEFAULT_CONTRACTS.passwordFPC,
          passwordFPC.address.toString(),
          currentPasswordFPCArtifactHash,
          options,
        )

        results.push({
          contractName: DEFAULT_CONTRACTS.passwordFPC,
          address: passwordFPC.address.toString(),
          artifactHash: currentPasswordFPCArtifactHash,
          skipped: false,
        })

        console.log(`   ✅ PasswordFPC deployed + funded at: ${passwordFPC.address.toString()}`)

        // The FPC paid its own deployment out of this reserve, so allow one fee limit of slack.
        const bootstrapAmount = resolveFeeJuiceAmount("PASSWORD_FPC_FEE_JUICE_AMOUNT")
        const bootstrapFeeLimit = (await createDeploymentGasSettings(wallet, 2))
          .getFeeLimit()
          .toBigInt()
        await assertReserveFunded(
          "PasswordFPC",
          passwordFPC.address,
          bootstrapAmount > bootstrapFeeLimit ? bootstrapAmount - bootstrapFeeLimit : 0n,
        )
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ Failed to deploy PasswordFPC: ${errorMsg}`)
        errors.push({ contractName: DEFAULT_CONTRACTS.passwordFPC, error: errorMsg })
      }
    }
  }

  // After Step D1, our FPC should be set on wallet (either from registry or newly deployed).
  // Clear feePaymentMethod - subsequent testnet/sandbox operations then use
  // wallet.getDefaultSendOptions(). Mainnet fee payment is decided by the PasswordFPC
  // postlude directly below.
  if (wallet.getOwnSponsorFPCAddress()) {
    feePaymentMethod = undefined
  } else if (options.sponsoredFpcAddress) {
    // FPC deployment failed but we have a bootstrap FPC — keep using it for remaining deploys
    console.log(
      "   ⚠️  Our FPC not deployed, continuing with Aztec's SponsoredFPC for remaining deploys",
    )
    // DON'T use setOwnSponsorFPCAddress — that uses our custom artifact which is incompatible
    // Keep feePaymentMethod as the SponsoredFeePaymentMethod from bootstrap
  }

  // ─────────────────────────────────────────────────────────────
  // D3. PasswordFPC postlude: reserve top-up, then payer activation
  // ─────────────────────────────────────────────────────────────
  //
  // Steady state bridges fee juice to FPC reserves only, never to the admin. Every post-D3 admin
  // tx pays through PasswordFPC's fee_entrypoint_private with FPC_PASSWORD — the same path the
  // email-registry JWK cron uses — activated here as: resolve + verify the password → heal the
  // reserve → fee-enforced probe → activate. Testnet runs this identically to mainnet so the
  // launch path is exercised before launch; the two differ only in whether sponsorFPC exists at
  // all, which no longer decides how the deploy pays for anything. Ordering is load-bearing twice
  // over: password verification runs BEFORE any L1 bridge (a claim that can never succeed must
  // not consume real funds), and the heal runs BEFORE setAllowDirectFeeJuice(false), while a
  // fallback claim is still possible — that window is what makes a drained reserve recoverable.
  let abortPostD3 = false
  let postD3SendOptions: (() => Promise<SendInteractionOptions>) | undefined
  const runPasswordFpcPostlude = network !== Network.SANDBOX || passwordFpcOnSandbox
  const activatePasswordFpcPayer = runPasswordFpcPostlude

  if (!runPasswordFpcPostlude) {
    logSkip("D3", "PasswordFPC postlude — skipping (sandbox without PASSWORD_FPC_ON_SANDBOX)")
  }
  if (runPasswordFpcPostlude) {
    logStep("D3", "PasswordFPC postlude: reserve top-up + payer activation...")
    const passwordFpcAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.passwordFPC,
    )

    if (!passwordFpcAddress && activatePasswordFpcPayer) {
      const msg =
        "PasswordFPC not in the registry after Step D2 — the PasswordFPC fee payer cannot " +
        "activate, and no admin transaction can pay fees. Include passwordFPC in this run or " +
        "deploy it first."
      console.error(`   ❌ ${msg}`)
      errors.push({ contractName: DEFAULT_CONTRACTS.passwordFPC, error: msg })
      abortPostD3 = true
    }

    // Resolve + verify FPC_PASSWORD before any funds move. resolvePasswordFpc registers the
    // FPC with this run's fresh PXE (every invocation starts with `rm -rf pxe-*`, so the D2
    // skip path leaves it unregistered) — the top-up claim and both probes need that. The
    // simulation here runs with fee enforcement OFF: it executes fee_entrypoint_private's
    // in-circuit password assert without requiring a funded reserve, so a rotated or wrong
    // password aborts before the L1 bridge instead of stranding the bridged message.
    let passwordFpcSource: Awaited<ReturnType<typeof resolvePasswordFpc>> | undefined
    if (activatePasswordFpcPayer && passwordFpcAddress && !abortPostD3) {
      try {
        passwordFpcSource = await resolvePasswordFpc(
          { contractService, node: wallet.node, pxe: wallet.pxe },
          process.env.FPC_PASSWORD,
        )
        // Mainnet-only invariant: Step D1 gates sponsorFPC out there, so a set address means a
        // poisoned registry or a gate regression. The sandbox rehearsal legitimately has one.
        if (network === Network.MAINNET && wallet.getOwnSponsorFPCAddress()) {
          throw new Error(
            "invariant violated: ownSponsorFPCAddress is set on mainnet while activating the " +
              "PasswordFPC payer",
          )
        }
        const probeGas = await createDeploymentGasSettings(wallet, 2)
        const feeJuiceL2 = await bridgeHandler.getFeeJuiceContractL2()
        await feeJuiceL2.methods.check_balance(0n).simulate({
          from: adminAddress,
          fee: {
            paymentMethod: new PasswordFPCPaymentMethod(
              passwordFpcSource.password,
              passwordFpcSource.address,
              probeGas,
            ),
            gasSettings: probeGas,
          },
        })
        console.log(`   PasswordFPC password verified against ${passwordFpcSource.address}`)
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ PasswordFPC payer resolution failed: ${errorMsg}`)
        errors.push({ contractName: "passwordFPC:activation", error: errorMsg })
        passwordFpcSource = undefined
        abortPostD3 = true
      }
    }

    // Reserve top-up (check-and-fund). One canonical gas-settings object sizes the reserve
    // check, the payment method, and the claim tx, so the check compares against the fee
    // limit the tx actually uses.
    if (passwordFpcAddress && !abortPostD3) {
      try {
        const topUpAmount = resolveFeeJuiceAmount("PASSWORD_FPC_FEE_JUICE_AMOUNT")
        const minBalance = resolveFeeJuiceMinBalance("PASSWORD_FPC_MIN_BALANCE")
        const reserve = await bridgeHandler.getL2Balance(passwordFpcAddress, adminAddress)
        if (reserve >= minBalance) {
          console.log(`   PasswordFPC fee-juice balance ${reserve} — no funding needed`)
        } else {
          console.log(
            `   PasswordFPC balance ${reserve} below ${minBalance} — bridging ${topUpAmount} fee juice...`,
          )
          const claimGas = await createDeploymentGasSettings(wallet, 2)
          const feeLimit = claimGas.getFeeLimit().toBigInt()
          // Payer preference, most-self-sufficient first: the reserve refills itself when it can
          // cover the claim's fee limit; otherwise a sponsorFPC if this network has one (testnet,
          // sandbox rehearsal); otherwise the sandbox bootstrap payer; otherwise admin-direct,
          // which is the break-glass landing path for a drained mainnet reserve. Every method is
          // rebuilt with claimGas — the wallet default embeds its own gas settings, and mixing two
          // gas objects lets a base-fee move fail the claim after the bridge already ran. An admin
          // that cannot cover the claim must fail BEFORE the L1 bridge leg, or the message strands.
          const sponsorAddress = wallet.getOwnSponsorFPCAddress()
          let claimPayer: FeePaymentMethod | undefined
          if (reserve >= feeLimit && passwordFpcSource) {
            claimPayer = new PasswordFPCPaymentMethod(
              passwordFpcSource.password,
              passwordFpcSource.address,
              claimGas,
            )
          } else if (sponsorAddress) {
            claimPayer = new ObsidionFeeJuicePaymentMethod(sponsorAddress, claimGas)
          } else if (network === Network.SANDBOX) {
            claimPayer = sandboxBootstrapPaymentMethod
          } else {
            const adminJuice = await bridgeHandler.getL2Balance(adminAddress, adminAddress)
            if (adminJuice < feeLimit) {
              throw new Error(
                `PasswordFPC reserve (${reserve}) and admin fee-juice balance (${adminJuice}) ` +
                  `are both below the claim fee limit (${feeLimit}). Bridge to the admin first ` +
                  `(pnpm bridge:fee-juice -n ${network} --recipient ` +
                  `${adminAddress.toString()}) and re-run.`,
              )
            }
            claimPayer = undefined
          }
          // Separate bridge and claim legs with the recovery command logged between them: if
          // the claim fails, the L1→L2 message stays claimable via the printed
          // `pnpm bridge:fee-juice -n <network> --recipient <fpc> --claimPayer admin
          // --claimOnly '<blob>'` instead of dying with the process.
          const bridgeResult = await bridgeHandler.bridge(
            topUpAmount,
            passwordFpcAddress,
            network !== Network.MAINNET,
            600,
            network === Network.SANDBOX ? adminAccount : undefined,
          )
          console.log(`   ⚠️  SAVE THIS — retry the claim with:`)
          console.log(
            `   pnpm bridge:fee-juice -n ${network} --recipient ${passwordFpcAddress.toString()} ` +
              `--claimPayer admin --claimOnly '${JSON.stringify({
                claimAmount: bridgeResult.claimAmount.toString(),
                claimSecret: bridgeResult.claimSecret.toString(),
                messageHash: bridgeResult.messageHash,
                messageLeafIndex: bridgeResult.messageLeafIndex.toString(),
              })}'`,
          )
          await bridgeHandler.claim(
            bridgeResult,
            passwordFpcAddress,
            adminAddress,
            false,
            claimPayer,
            claimPayer ? claimGas : undefined,
          )
          // The reserve may have paid for its own refill claim, so allow one fee limit of slack.
          const topUpTarget = reserve + topUpAmount
          await assertReserveFunded(
            "PasswordFPC",
            passwordFpcAddress,
            topUpTarget > feeLimit ? topUpTarget - feeLimit : 0n,
          )
        }
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ PasswordFPC funding check failed: ${errorMsg}`)
        errors.push({ contractName: "passwordFPC:funding", error: errorMsg })
      }
    }

    // Activation: a fee-ENFORCED probe of the same empty-tx shape. skipFeeEnforcement
    // defaults to true in simulation — overriding it is the point: this proves the reserve
    // can actually cover a fee at current prices before the payer goes live. The payload is
    // a private call, so the simulation runs through the entrypoint path and executes
    // fee_entrypoint_private (a leading public-static call would take the node fast path and
    // skip fees entirely).
    if (activatePasswordFpcPayer && passwordFpcSource && !abortPostD3) {
      try {
        const source = passwordFpcSource
        // Fresh options per tx: the payment method captures gas settings at construction, so a
        // single instance reused across a long deploy would carry stale fee limits.
        postD3SendOptions = async () => {
          const gas = await createDeploymentGasSettings(wallet, 2)
          return {
            from: adminAddress,
            fee: {
              paymentMethod: new PasswordFPCPaymentMethod(source.password, source.address, gas),
              gasSettings: gas,
            },
          }
        }

        const feeJuiceL2 = await bridgeHandler.getFeeJuiceContractL2()
        const probeOptions = await postD3SendOptions()
        await feeJuiceL2.methods
          .check_balance(0n)
          .simulate({ ...probeOptions, skipFeeEnforcement: false })
        console.log(
          `   ✅ PasswordFPC payer active for all remaining steps (probe passed at ${source.address.toString()})`,
        )

        wallet.setAllowDirectFeeJuice(false)
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ PasswordFPC payer activation failed: ${errorMsg}`)
        errors.push({ contractName: "passwordFPC:activation", error: errorMsg })
        // Leave allow-direct as-is: nothing below runs, and a recovery re-run needs the
        // pre-activation admin-direct window.
        postD3SendOptions = undefined
        abortPostD3 = true
      }
    }
  }

  if (abortPostD3) {
    console.error(
      "   ⏭️  Skipping all remaining deploy steps — no usable fee payer. See errors above; " +
        "the summary below still reflects everything done so far.",
    )
  }

  // ─────────────────────────────────────────────────────────────
  // D4. PublicChecks publish
  // ─────────────────────────────────────────────────────────────

  // PublicChecks is required for paylink claim (and other public-kernel paths). Sandbox
  // tests publish it via ensurePublicChecksPublished; do the same on every deploy once a
  // fee payer is available. Idempotent.
  {
    const sponsorReady = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    if ((sponsorReady || network === Network.MAINNET) && !abortPostD3) {
      try {
        logStep("D4", "Ensuring PublicChecks is published...")
        const { ensurePublicChecksPublished } = await import("./ensurePublicChecks.js")
        await ensurePublicChecksPublished(wallet, adminAddress, postD3SendOptions)
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ PublicChecks publish failed: ${errorMsg}`)
        errors.push({ contractName: "publicChecks", error: errorMsg })
      }
    } else {
      logSkip(
        "D4",
        abortPostD3
          ? "PublicChecks — skipping (aborted: no usable fee payer)"
          : "PublicChecks — skipping (no sponsorFPC fee payer yet)",
      )
    }
  }

  // ─────────────────────────────────────────────────────────────
  // D5. ObsidionFPC Deployment
  // ─────────────────────────────────────────────────────────────

  const shouldDeployObsidionFPC =
    shouldDeploy(DEFAULT_CONTRACTS.obsidionFPC, options) && !abortPostD3

  if (!shouldDeployObsidionFPC) {
    logSkip(
      "D5",
      shouldDeploy(DEFAULT_CONTRACTS.obsidionFPC, options) && abortPostD3
        ? "ObsidionFPC — skipping (aborted: no usable fee payer)"
        : "ObsidionFPC — skipping (not in scope)",
    )
  }
  if (shouldDeployObsidionFPC) {
    // Ensure Aztec's deterministic SponsoredFPC is registered with PXE
    // (needed by sendEmptyTxs which uses it internally for block advancement)
    try {
      const { getSponsoredFPCInstance } = await import("@obsidion/sdk")
      const { SponsoredFPCContract } = await import("@aztec/noir-contracts.js/SponsoredFPC")
      const sponsoredInstance = await getSponsoredFPCInstance()
      await wallet.pxe.registerContractClass(SponsoredFPCContract.artifact)
      await wallet.pxe.registerContract(sponsoredInstance)
    } catch {
      // Already registered or not available — not critical
    }
    const existingObsidionFPC = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.obsidionFPC,
    )
    const obsidionFPCArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionFPC,
    )
    const currentObsidionFPCArtifactHash = (
      await computeArtifactHash(obsidionFPCArtifact)
    ).toString()
    const savedObsidionFPCArtifactHash = getSavedArtifactHash(
      DEFAULT_CONTRACTS.obsidionFPC,
      options,
    )
    const obsidionFPCArtifactMatches =
      savedObsidionFPCArtifactHash === currentObsidionFPCArtifactHash

    let obsidionFpcExistsOnChain = false
    if (existingObsidionFPC) {
      try {
        const instance = await node.getContract(existingObsidionFPC)
        obsidionFpcExistsOnChain = instance !== undefined
      } catch {
        obsidionFpcExistsOnChain = false
      }
    }

    if (
      existingObsidionFPC &&
      obsidionFpcExistsOnChain &&
      !options.forceRedeploy &&
      obsidionFPCArtifactMatches
    ) {
      logSkip("D5", `ObsidionFPC already exists at ${existingObsidionFPC}, skipping...`)
      results.push({
        contractName: DEFAULT_CONTRACTS.obsidionFPC,
        address: existingObsidionFPC.toString(),
        artifactHash: "",
        skipped: true,
        reason: "Already deployed",
      })
    } else {
      if (existingObsidionFPC && obsidionFpcExistsOnChain && !obsidionFPCArtifactMatches) {
        logStep(
          "D5",
          `ObsidionFPC artifact changed for ${existingObsidionFPC}; deploying fresh instance...`,
        )
      } else if (existingObsidionFPC && !obsidionFpcExistsOnChain) {
        logStep("D5", `ObsidionFPC in registry (${existingObsidionFPC}) not found on-chain`)
        console.log(`   📝 Sandbox was likely restarted. Deploying fresh ObsidionFPC...`)
      } else {
        logStep("D5", "Deploying ObsidionFPC...")
      }

      try {
        const certChainVkeyHash = await getAppAttestCertChainVkeyHash()
        const certChainRootCaHash = await getAppAttestRootCaHash()

        // l1Client + bridgeHandler created in Step B; reuse here.
        if (!fpcManager) {
          fpcManager = new FPCManager(
            wallet,
            fpcDeployer,
            bridgeHandler,
            adminAccount,
            contractService,
          )
        }

        // Fee payer order: the activated PasswordFPC payer when the postlude set one (testnet+,
        // or the sandbox rehearsal), else an explicit bootstrap payer, else our own funded
        // SponsorFPC reconstructed from the wallet's address. Both of this step's txs — the
        // deploy and the funding claim after its L1 bridge — go through it, so the admin's own
        // fee juice is never a fallback here.
        const ownFpcAddress = wallet.getOwnSponsorFPCAddress()
        let obsidionFpcFeeMethod: FeePaymentMethod | undefined = feePaymentMethod
        if (!obsidionFpcFeeMethod && ownFpcAddress) {
          obsidionFpcFeeMethod = new ObsidionFeeJuicePaymentMethod(
            ownFpcAddress,
            await createDeploymentGasSettings(wallet),
          )
        }

        const obsidionFPC = await fpcManager.deployAndFundObsidionFPC(
          certChainVkeyHash,
          certChainRootCaHash,
          {
            network,
            existingSponsoredPaymentMethod: postD3SendOptions ? undefined : obsidionFpcFeeMethod,
            sendOptionsFactory: postD3SendOptions,
            feeJuiceAmount: resolveFeeJuiceAmount("OBSIDION_FPC_FEE_JUICE_AMOUNT"),
            minBalanceThreshold: resolveFeeJuiceMinBalance("OBSIDION_FPC_MIN_BALANCE"),
            bridgeTimeoutSeconds: network === Network.SANDBOX ? 120 : 600,
          },
        )

        // ObsidionFPC never pays for its own funding leg, so the full amount must be there —
        // unless the reserve was already above the threshold and funding was skipped.
        const obsidionAmount = resolveFeeJuiceAmount("OBSIDION_FPC_FEE_JUICE_AMOUNT")
        const obsidionMinBalance = resolveFeeJuiceMinBalance("OBSIDION_FPC_MIN_BALANCE")
        await assertReserveFunded(
          "ObsidionFPC",
          obsidionFPC.address,
          obsidionAmount < obsidionMinBalance ? obsidionAmount : obsidionMinBalance,
        )

        saveDeploymentProgress(
          DEFAULT_CONTRACTS.obsidionFPC,
          obsidionFPC.address.toString(),
          currentObsidionFPCArtifactHash,
          options,
        )

        results.push({
          contractName: DEFAULT_CONTRACTS.obsidionFPC,
          address: obsidionFPC.address.toString(),
          artifactHash: currentObsidionFPCArtifactHash,
          skipped: false,
        })

        console.log(`   ✅ ObsidionFPC deployed at: ${obsidionFPC.address.toString()}`)
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ Failed to deploy ObsidionFPC: ${errorMsg}`)
        errors.push({ contractName: DEFAULT_CONTRACTS.obsidionFPC, error: errorMsg })
      }
    }
  }

  // Sandbox check-and-fund for the ObsidionFPC: same failure shape as the
  // sponsorFPC — a crash between its deploy and its funding leaves it at zero,
  // and reruns take the skip path which funds nothing. Never runs after an
  // abort: the run has announced that nothing else executes, so no funding tx may fire.
  if (network === Network.SANDBOX && !abortPostD3) {
    const obsidionFpcToFund = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.obsidionFPC,
    )
    if (obsidionFpcToFund) {
      logStep("D5", "ObsidionFPC reserve check (funds if empty)...")
      try {
        const { ensureSponsorFpcFunded } = await import("./ensureSponsorFpcFunded.js")
        await ensureSponsorFpcFunded({
          wallet,
          from: adminAccount,
          paymentMethod: sandboxBootstrapPaymentMethod,
          sponsorFpcAddress: obsidionFpcToFund,
          l1RpcUrl,
        })
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ ObsidionFPC funding check failed: ${errorMsg}`)
        errors.push({ contractName: "obsidionFPC:funding", error: errorMsg })
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // D6–D7. Registry contract deployments (oidcKeyRegistry, claimFpc)
  // ─────────────────────────────────────────────────────────────

  // Helper to deploy a contract with idempotency check
  const deployIfNeeded = async (
    contractName: DeployableContract,
    deployFn: () => Promise<{ address: AztecAddress }>,
    getArtifact: () => Promise<ContractArtifact>,
    /**
     * `step` is the banner label (D6, D7, …). `configHash`: for contracts whose
     * constructor config is immutable on-chain AND deployment-coupled — a fingerprint
     * of that config. An address alone cannot show whether a live instance is
     * still correct, so when the fingerprint moves — or was never recorded — the contract is
     * redeployed rather than skipped. Artifact drift redeploys regardless (same rule as
     * Steps D1/D2/D5); the fingerprint additionally catches config-only changes.
     */
    opts: { step: string; configHash?: () => Promise<string> },
  ): Promise<void> => {
    if (abortPostD3) {
      logSkip(opts.step, `${contractName} — skipping (aborted: no usable fee payer)`)
      return
    }
    if (!shouldDeploy(contractName, options)) {
      logSkip(opts.step, `${contractName} — skipping (not in scope)`)
      return
    }

    let configHash: string | undefined

    // Idempotency check. The registry file survives sandbox chain resets, so on
    // sandbox trust it only when the instance is actually live on-chain — a
    // file-only skip strands every consumer on a dead address ("Contract
    // instance not found").
    if (!options.forceRedeploy) {
      const existing = await contractService.getContractAddress(contractName as ContractName)
      if (existing) {
        const live =
          options.network !== Network.SANDBOX || (await wallet.node.getContract(existing)) != null
        if (!live) {
          logStep(
            opts.step,
            `${contractName} registry address ${existing} has no instance on-chain (fresh sandbox); redeploying...`,
          )
        } else {
          // Same rule as Steps D1/D2/D5: a recompiled artifact means PXE holds no artifact
          // for the on-chain class, so the instance is unusable — redeploy, don't skip.
          // Requires a recorded hash: a registry predating hash-stamping still skips.
          const savedArtifactHash = getSavedArtifactHash(contractName, options)
          let artifactStale = false
          if (savedArtifactHash) {
            const currentArtifactHash = (await computeArtifactHash(await getArtifact())).toString()
            artifactStale = savedArtifactHash !== currentArtifactHash
          }
          configHash = opts?.configHash ? await opts.configHash() : undefined
          const savedConfigHash = configHash ? getSavedConfigHash(contractName, options) : undefined
          if (!artifactStale && (!configHash || savedConfigHash === configHash)) {
            logSkip(opts.step, `${contractName} already deployed at ${existing}, skipping...`)
            results.push({
              contractName,
              address: existing.toString(),
              artifactHash: "",
              skipped: true,
              reason: "Already deployed",
            })
            return
          }
          logStep(
            opts.step,
            artifactStale
              ? `${contractName} artifact changed for ${existing}; redeploying...`
              : `${contractName} config drifted (recorded ${savedConfigHash ?? "none"}, ` +
                  `computed ${configHash}); redeploying...`,
          )
        }
      }
    }

    try {
      logStep(opts.step, `Deploying ${contractName}...`)
      const { address } = await deployFn()
      const artifact = await getArtifact()
      const artifactHash = (await computeArtifactHash(artifact)).toString()
      configHash ??= opts?.configHash ? await opts.configHash() : undefined

      saveDeploymentProgress(contractName, address.toString(), artifactHash, options, configHash)

      results.push({
        contractName,
        address: address.toString(),
        artifactHash,
        skipped: false,
      })

      console.log(`   ✅ ${contractName} deployed at: ${address.toString()}`)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      console.error(`   ❌ Failed to deploy ${contractName}: ${errorMsg}`)
      errors.push({ contractName, error: errorMsg })
    }
  }

  // OIDC key registry
  let oidcKeyRegistryAddress: AztecAddress | null = null
  await deployIfNeeded(
    DEFAULT_CONTRACTS.oidcKeyRegistry,
    async () => {
      if (!googleClientId || !emailRegistryUrl) {
        throw new Error("GOOGLE_CLIENT_ID or EMAIL_REGISTRY_URL is not set")
      }

      const firstBlock = (await wallet.node.getBlock(BlockNumber(1))) as
        | { hash?: unknown }
        | undefined
      const firstBlockHash =
        typeof firstBlock?.hash === "function"
          ? await (firstBlock.hash as () => Promise<unknown> | unknown)()
          : firstBlock?.hash
      const networkId = firstBlockHash?.toString() || ""

      const emailRegistryServer = new OidcKeyRegistryServer(
        wallet,
        adminAccount,
        networkId,
        contractService,
      )

      // With the postlude payer active (testnet+, or the sandbox rehearsal) every send threads
      // the PasswordFPC options explicitly — on mainnet the wallet has no default payer at all
      // (no sponsorFPC, allow-direct off after activation). Only a run without an activated
      // payer (plain sandbox) passes undefined and keeps the sponsorFPC wallet default.
      const contract = await emailRegistryServer.deployOidcKeyRegistry(
        postD3SendOptions ? await postD3SendOptions() : undefined,
      )
      oidcKeyRegistryAddress = contract.address

      // Batch add all AUDs + JWKs in a single tx
      const appleAud = process.env.APPLE_AUD || "xyz.obsidion.mobile"
      console.log("   Adding AUDs and JWKs to email registry...")
      const pkr = new PublicKeyRegistry()
      const [googleKeys, appleKeys] = await Promise.all([
        pkr.getGooglePublicKeys(),
        pkr.getApplePublicKeys(),
      ])
      const googleJwkIds = googleKeys.filter((k) => k.jwk_id != null).map((k) => BigInt(k.jwk_id!))
      const appleJwkIds = appleKeys.filter((k) => k.jwk_id != null).map((k) => BigInt(k.jwk_id!))

      await emailRegistryServer.batchAddAudsAndIssuerJwks(
        [googleClientId, appleAud],
        googleJwkIds,
        appleJwkIds,
        postD3SendOptions ? await postD3SendOptions() : undefined,
      )

      return { address: contract.address }
    },
    () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.oidcKeyRegistry),
    { step: "D6" },
  )

  // ClaimFPC — campaign sponsorship for App-Attest-less clients. Its policy is baked into an
  // immutable constructor config bound to the live oxide deployment, so the fingerprint below is
  // what decides whether an already-deployed instance is still the right one (see the
  // `configHash` note on `deployIfNeeded`). Built once and shared: the check needs the same
  // config the deploy would use, and it costs L1 reads plus a resolver-record fetch.
  let claimFpcConfig: Promise<Awaited<ReturnType<typeof buildClaimFpcConfig>>> | null = null
  const getClaimFpcConfig = () => {
    claimFpcConfig ??= (async () => {
      const registryDir = dirname(registryPath)
      const tuple = await loadOxideTupleForDeploy(network, resolvePath(registryDir, "sandbox.json"))
      if (!tuple.registry || !tuple.accountFactory || !tuple.l2Token) {
        throw new Error(
          "oxide manifest lacks registry / accountFactory / l2Token — ClaimFPC cannot bind its " +
            "eligibility constants without them",
        )
      }

      const [tokenArtifact, paylinkArtifact, accountArtifact, claimFpcArtifact] = await Promise.all(
        [
          contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken),
          contractService.getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect),
          contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccountAlpha),
          contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc),
        ],
      )

      return await buildClaimFpcConfig({
        sipa: await resolveClaimFpcSipaPins(l1Client as never, tuple, network),
        l1: l1Client as never,
        registry: tuple.registry as Hex,
        factory: tuple.accountFactory as Hex,
        chainId: l1ChainId,
        domainOwnerPubKey: await resolveDomainOwnerPubKey({
          accountServiceUrl: process.env.ACCOUNT_SERVICE_URL,
          envFile: resolvePath(registryDir, "../account-service/.env.sandbox"),
        }),
        token: AztecAddress.fromStringUnsafe(tuple.l2Token),
        artifacts: {
          token: tokenArtifact,
          paylinkDirect: paylinkArtifact,
          account: accountArtifact,
          claimFpc: claimFpcArtifact,
        },
      })
    })()
    return claimFpcConfig
  }

  await deployIfNeeded(
    DEFAULT_CONTRACTS.claimFpc,
    async () => {
      const config = await getClaimFpcConfig()

      if (!fpcManager) {
        fpcManager = new FPCManager(
          wallet,
          fpcDeployer,
          bridgeHandler,
          adminAccount,
          contractService,
        )
      }
      // With the postlude payer active (testnet+, or the sandbox rehearsal) the PasswordFPC
      // options factory pays both legs (deploy + funding claim) with fresh gas per tx. Without
      // it, feePaymentMethod is undefined past Step D1 by design — deployAndFundClaimFPC then
      // falls back to the wallet's own funded SponsorFPC.
      const fpc = await fpcManager.deployAndFundClaimFPC(config, {
        network,
        existingSponsoredPaymentMethod: feePaymentMethod,
        sendOptionsFactory: postD3SendOptions,
        feeJuiceAmount: resolveFeeJuiceAmount("CLAIM_FPC_FEE_JUICE_AMOUNT"),
        minBalanceThreshold: resolveFeeJuiceMinBalance("CLAIM_FPC_MIN_BALANCE"),
        // Every other funding path overrides the 120s default; without this one
        // claimFpc alone gets 120s for an L1→L2 message, which testnet does not
        // reliably make, so its funding times out while D1, D2 and D5 succeed.
        bridgeTimeoutSeconds: network === Network.SANDBOX ? 120 : 600,
      })
      return { address: fpc.address }
    },
    () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc),
    { step: "D7", configHash: async () => hashClaimFpcConfig(await getClaimFpcConfig()) },
  )

  // Get email registry address if not deployed but needed for paylink
  if (!oidcKeyRegistryAddress) {
    const storedAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.oidcKeyRegistry,
    )
    oidcKeyRegistryAddress = storedAddress ?? null
  }

  // // SendToEmail (needs email registry address)
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.sendToEmail,
  //   async () => {
  //     if (!oidcKeyRegistryAddress) {
  //       throw new Error("Email registry address required for sendToEmail")
  //     }

  //     const secret = Fr.random()
  //     const pubKeys = (await deriveKeys(secret)).publicKeys
  //     const emailHash = Fr.random()
  //     const amount = 0

  //     const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sendToEmail)
  //     const escrow = SendToEmailContract.deployWithPublicKeys(
  //       pubKeys,
  //       wallet,
  //       artifact,
  //       amount,
  //       emailHash,
  //       AztecAddress.ZERO,
  //       oidcKeyRegistryAddress,
  //     )

  //     await escrow.register({ skipClassPublication: false })
  //     const instance = await escrow.getInstance()
  //     await wallet.registerContract(instance, artifact, secret)
  //     const sendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod)
  //     await escrow.send(sendOptions).wait({ timeout })

  //     return { address: instance.address }
  //   },
  //   () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.sendToEmail),
  // )

  // ─────────────────────────────────────────────────────────────
  // E. Deploy L1 bridge infrastructure
  // ─────────────────────────────────────────────────────────────

  let l1PortalAddress = options.portalAddress
  let l1TokenAddress: string | undefined

  // Load existing L1 addresses from local registry file (the remote ContractService
  // registry may not have L1 addresses, so read directly from the JSON file).
  // Skip when --force + --deployL1 so that L1 contracts get redeployed fresh.
  const skipL1Load = options.forceRedeploy && options.deployL1
  try {
    const regPath = options.registryPath || DEFAULT_REGISTRY_PATH
    const regData = JSON.parse(readFileSync(regPath, "utf8"))
    const l1Addrs =
      regData?.[options.version]?.l1Addresses?.[network] ?? regData?.l1Addresses?.[network]
    if (l1Addrs && !skipL1Load) {
      if (!l1PortalAddress && l1Addrs.portal) l1PortalAddress = l1Addrs.portal
      if (!l1TokenAddress && l1Addrs.token) l1TokenAddress = l1Addrs.token
    }
  } catch {}

  // Step E is SANDBOX-ONLY: deploy the local L1 stack (MockERC20 +
  // OxidePortal + pool) on anvil and mint test tokens — the local environment
  // is obsidion-deployed end to end (mocked enclave signer). On testnet+
  // deploy.ts deploys nothing on L1: the token and OxidePortal are oxide-owned
  // (addresses arrive via oxide's env-registry manifest at runtime,
  // sync-from-oxide fills the registry-file fallback slots), and the mainnet
  // OxideAccountFactory is deployed by the operator runbook, not here.
  const isSandbox = network === Network.SANDBOX
  const needsL1Deploy = isSandbox && !l1PortalAddress
  if (!(options.deployL1 && needsL1Deploy && !abortPostD3)) {
    logSkip(
      "E",
      abortPostD3 && options.deployL1 && needsL1Deploy
        ? "Local L1 bridge stack — skipping (aborted: no usable fee payer)"
        : !isSandbox
        ? "Local L1 bridge stack — skipping (sandbox only; L1 is oxide-owned on testnet+)"
        : l1PortalAddress
        ? "Local L1 bridge stack — skipping (portal already deployed)"
        : "Local L1 bridge stack — skipping (deployL1 not set)",
    )
  }
  if (options.deployL1 && needsL1Deploy && !abortPostD3) {
    logStep("E", `Deploying local L1 bridge stack (${network})...`)

    try {
      const { createPublicClient, createWalletClient, http } = await import("viem")
      const { privateKeyToAccount } = await import("viem/accounts")
      const { foundry, sepolia } = await import("viem/chains")

      const l1Chain = isSandbox ? foundry : sepolia
      const l1PrivateKey = (
        isSandbox
          ? process.env.L1_PRIVATE_KEY_SANDBOX ?? process.env.L1_PRIVATE_KEY
          : process.env.L1_PRIVATE_KEY
      ) as `0x${string}`
      if (!l1PrivateKey) throw new Error("L1_PRIVATE_KEY env var is required for L1 deployment")

      const relayerAccount = privateKeyToAccount(
        l1PrivateKey.startsWith("0x") ? l1PrivateKey : `0x${l1PrivateKey}`,
      )
      const l1Public = createPublicClient({ chain: l1Chain, transport: http(l1RpcUrl) })
      const l1Wallet = createWalletClient({
        account: relayerAccount,
        chain: l1Chain,
        transport: http(l1RpcUrl),
      })

      if (isSandbox) {
        const nodeInfo = await node.getNodeInfo()
        const l1Addrs = nodeInfo.l1ContractAddresses

        const l1Deployment = await deployLocalSandboxL1Stack(l1Wallet, l1Public, {
          registry: l1Addrs.registryAddress.toString() as `0x${string}`,
          rollup: l1Addrs.rollupAddress.toString() as `0x${string}`,
          rollupVersion: BigInt(nodeInfo.rollupVersion),
        })

        l1PortalAddress = l1Deployment.tokenPortal
        l1TokenAddress = l1Deployment.testToken

        console.log(`   ✅ TokenPortal: ${l1PortalAddress}`)
        console.log(`   ✅ TestERC20: ${l1TokenAddress}`)

        saveL1Addresses(
          options.version,
          network,
          {
            token: l1TokenAddress!,
            portal: l1PortalAddress,
          },
          options.registryPath,
        )

        // Mint test tokens + gas ETH to the depositor (anvil account #1 default)
        const depositorAddr = process.env.DEPOSITOR_ADDRESS?.startsWith("0x")
          ? process.env.DEPOSITOR_ADDRESS
          : options.depositorAddress?.startsWith("0x")
          ? options.depositorAddress
          : "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
        const depositor = depositorAddr as `0x${string}`
        const mintAmount = 10000n * 10n ** BigInt(OXIDE_TEST_TOKEN_DECIMALS)

        const ethTxHash = await l1Wallet.sendTransaction({
          to: depositor,
          value: 10n * 10n ** 18n, // 10 ETH
          chain: l1Chain,
        })
        await l1Public.waitForTransactionReceipt({ hash: ethTxHash })
        console.log(`   ✅ Sent 10 ETH to depositor ${depositor}`)

        await mintTestTokens(
          l1Wallet,
          l1Public,
          l1TokenAddress! as `0x${string}`,
          depositor,
          mintAmount,
        )
        console.log(`   ✅ Minted 10,000 test tokens to depositor ${depositor}`)
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      console.error(`   ❌ L1 deployment failed: ${errorMsg}`)
      errors.push({ contractName: "localL1Sandbox" as any, error: errorMsg })
    }
  }

  // ─────────────────────────────────────────────────────────────
  // F. Token Deployments
  // ─────────────────────────────────────────────────────────────

  // Token names were validated at the top of deployContracts (before any
  // side effects). Step F also fires when --includes names assertedToken,
  // so a scoped include can't silently skip the token deploy.
  const includesAssertedToken = options.includes?.includes(
    DEFAULT_CONTRACTS.assertedToken as DeployableContract,
  )
  const shouldDeployTokens =
    options.deployLocalTokens ||
    (options.deployTokens && options.deployTokens.length > 0) ||
    includesAssertedToken

  if (shouldDeployTokens && !abortPostD3) {
    logStep("F", `Deploying the consolidated bridge/token (assertedToken)...`)

    try {
      // Build send options with fee payment: the PasswordFPC payer when active (testnet+, or
      // the sandbox rehearsal), else the bootstrap FPC or wallet default.
      const tokenSendOptions = postD3SendOptions
        ? await postD3SendOptions()
        : await createSendOptions(wallet, adminAddress, feePaymentMethod)

      // When force-redeploying, the old bridge artifact may not match the on-chain version.
      // Remove stale addresses so TokenService.create doesn't try to register them.
      if (options.forceRedeploy) {
        await contractService.removeContract("assertedToken")
      }

      // Deploy the consolidated token bridge (assertedToken).
      //
      // Use a dedicated TokenService instance bound to `assertedToken` so the
      // inherited `deployContract` writes the bridge address under the
      // `assertedToken` registry key.
      const bridgeDeployService = await TokenService.create(wallet, adminAccount)
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )

      const storedBridge = await contractService.getContractAddress(DEFAULT_CONTRACTS.assertedToken)
      let bridgeAddress: AztecAddress | undefined
      if (!storedBridge || options.forceRedeploy) {
        const { EthAddress } = await import("@aztec/aztec.js/addresses")
        const portalEthAddress = l1PortalAddress
          ? EthAddress.fromString(l1PortalAddress)
          : EthAddress.ZERO
        const bridge = await bridgeDeployService.deployBridge(
          portalEthAddress,
          "Bridge",
          "BRIDGE",
          0,
          { sendOptions: tokenSendOptions },
        )
        bridgeAddress = bridge.address
        const bridgeArtifactHash = (await computeArtifactHash(bridgeArtifact)).toString()
        saveDeploymentProgress(
          "assertedToken",
          bridge.address.toString(),
          bridgeArtifactHash,
          options,
        )
        results.push({
          contractName: "assertedToken" as DeployableContract,
          address: bridge.address.toString(),
          artifactHash: bridgeArtifactHash,
          skipped: false,
        })
        console.log(`   ✅ Token Bridge deployed at: ${bridge.address.toString()}`)
      } else {
        bridgeAddress = storedBridge
        console.log(`   Token Bridge already deployed at ${storedBridge}, skipping...`)
      }

      // The legacy separate "USDC" token deploy is gone: token + bridge are
      // the same consolidated assertedToken contract ("BOLD" survives only as
      // its display symbol). The bridge deploy above IS the token deploy.
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      console.error(`   ❌ Failed to deploy bridge/tokens: ${errorMsg}`)
      errors.push({ contractName: "tokens", error: errorMsg })
    }
  } else if (options.tokenAddresses && !abortPostD3) {
    // Use a pre-deployed token address (consolidated assertedToken contract)
    logStep("F", "Registering pre-deployed tokens...")

    const tokenArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.assertedToken,
    )
    const artifactHash = (await computeArtifactHash(tokenArtifact)).toString()

    if (options.tokenAddresses.assertedToken) {
      saveDeploymentProgress(
        "assertedToken",
        options.tokenAddresses.assertedToken,
        artifactHash,
        options,
      )
    }
    console.log("   ✅ Token addresses registered")
  } else {
    logSkip(
      "F",
      (shouldDeployTokens || options.tokenAddresses) && abortPostD3
        ? "assertedToken — skipping (aborted: no usable fee payer)"
        : "assertedToken — skipping (not in scope)",
    )
  }

  // ─────────────────────────────────────────────────────────────
  // G. Initialize L1 portal → L2 bridge link (SANDBOX ONLY)
  // ─────────────────────────────────────────────────────────────
  // On testnet+ the OxidePortal is oxide-deployed and oxide-initialized — its
  // binding arrives ready via the env-registry manifest, so there is nothing
  // to initialize. Locally, the portal deployed in E must be linked to the
  // bridge deployed in Step F.

  if (network !== Network.SANDBOX) {
    logSkip("G", "L1 portal → L2 bridge link — skipping (oxide-owned off sandbox)")
  } else if (abortPostD3) {
    logSkip("G", "L1 portal → L2 bridge link — skipping (aborted: no usable fee payer)")
  }
  if (network === Network.SANDBOX && !abortPostD3) {
    // Resolve bridge address from the local JSON file (saveDeploymentProgress writes here,
    // but ContractService's in-memory map may not have the freshly deployed address yet)
    let l2BridgeAddress: string | undefined
    try {
      const regPath = options.registryPath || DEFAULT_REGISTRY_PATH
      const regData = JSON.parse(readFileSync(regPath, "utf8"))
      l2BridgeAddress = regData[options.version]?.assertedToken?.address?.[network]
    } catch {}

    if (!l1PortalAddress || !l2BridgeAddress || !l1TokenAddress) {
      logSkip(
        "G",
        `Skipping portal init (portal=${!!l1PortalAddress}, bridge=${!!l2BridgeAddress}, token=${!!l1TokenAddress})`,
      )
    } else {
      try {
        const { createPublicClient, createWalletClient, http } = await import("viem")
        const { privateKeyToAccount } = await import("viem/accounts")
        const { foundry } = await import("viem/chains")
        const { OxidePortalAbi } = await import("@oxide/l1-contracts")

        const _l1Key = (process.env.L1_PRIVATE_KEY_SANDBOX ??
          process.env.L1_PRIVATE_KEY) as `0x${string}`

        if (_l1Key) {
          const relayerAccount = privateKeyToAccount(
            _l1Key.startsWith("0x") ? _l1Key : `0x${_l1Key}`,
          )
          const l1Public = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
          const l1Wallet = createWalletClient({
            account: relayerAccount,
            chain: foundry,
            transport: http(l1RpcUrl),
          })

          // Check if portal is already initialized before calling initialize()
          const isInitialized = await l1Public.readContract({
            address: l1PortalAddress as `0x${string}`,
            abi: [
              {
                name: "$initialized",
                type: "function",
                inputs: [],
                outputs: [{ type: "bool" }],
                stateMutability: "view",
              },
            ],
            functionName: "$initialized",
          })

          if (isInitialized) {
            // OxidePortal's `initialize` is one-shot — once bound to an L2 bridge,
            // the binding cannot be moved. If the L2 bridge has been redeployed
            // we must redeploy the portal too. Surface this loudly so an
            // operator can react.
            const desiredBridge = AztecAddress.fromStringUnsafe(l2BridgeAddress)
              .toString()
              .toLowerCase()
            const portalBridge = (
              (await l1Public.readContract({
                address: l1PortalAddress as `0x${string}`,
                abi: OxidePortalAbi,
                functionName: "$l2Portal",
              })) as `0x${string}`
            ).toLowerCase()

            if (portalBridge === desiredBridge) {
              logSkip(
                "G",
                `L1 portal already linked to current L2 bridge (${desiredBridge.slice(
                  0,
                  10,
                )}...), skipping`,
              )
            } else {
              console.error(
                `\n📦 Step G: L1 portal linked to STALE L2 bridge\n` +
                  `   stored:  ${portalBridge}\n` +
                  `   desired: ${desiredBridge}\n` +
                  `   ⚠️ OxidePortal binding is immutable — redeploy the portal to bind to the new bridge.`,
              )
              // OxidePortal has no migrate surface — exit cleanly so the
              // operator can decide whether to redeploy.
              throw new Error(
                `OxidePortal at ${l1PortalAddress} is bound to a stale L2 bridge (${portalBridge}); redeploy the portal to bind to ${desiredBridge}.`,
              )
            }
          } else {
            logStep("G", `Initializing L1 portal → L2 bridge link...`)

            await initializeLocalSandboxPortal(
              l1Wallet,
              l1Public,
              l1PortalAddress as `0x${string}`,
              AztecAddress.fromStringUnsafe(l2BridgeAddress),
            )
            console.log(
              `   ✅ L1 portal initialized (linked to L2 bridge ${l2BridgeAddress.slice(
                0,
                10,
              )}...)`,
            )
          }
        } else {
          logSkip(
            "G",
            "L1 portal → L2 bridge link — skipping (no L1 signer: L1_PRIVATE_KEY_SANDBOX / L1_PRIVATE_KEY unset)",
          )
        }
      } catch (initErr) {
        console.error(
          `   ⚠️ Portal initialization failed:`,
          initErr instanceof Error ? initErr.message : initErr,
        )
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // H. Paylink contracts: refresh VKEY_HASH (if paylink_email),
  //    compile selected paylinks, regenerate the @obsidion/core
  //    auto-gen snapshot. The snapshot regen runs even when
  //    only a subset is recompiled — refreshPaylinkClassIdSnapshot
  //    preserves prior values for paylinks not in this set.
  // ─────────────────────────────────────────────────────────────

  // Respect includes/excludes for paylink contracts (camelCase names in DEFAULT_CONTRACTS)
  const contractDirs: string[] = ["paylink_email", "paylink_direct"].filter((dir) => {
    const contractName = dir.replace(/_([a-z])/g, (_, c: string) =>
      c.toUpperCase(),
    ) as DeployableContract
    return shouldDeploy(contractName, options)
  })

  const shouldBuildPaylink = contractDirs.length > 0

  if (!shouldBuildPaylink) {
    logSkip("H", "Paylink compile — skipping (not in scope)")
  } else if (abortPostD3) {
    logSkip("H", "Paylink compile — skipping (aborted: no usable fee payer)")
  }
  if (shouldBuildPaylink && !abortPostD3) {
    logStep("H", "Paylink compile + class id snapshot refresh...")
    try {
      // Refresh the ZKJWT_VKEY_HASH constant + committed vk whenever the email
      // paylink is in scope. the hash is no longer baked into
      // paylink_email bytecode, so this no longer gates the compile for class-id
      // reasons — but the email deposit still sources its vkey_hash from this
      // constant, so it must stay fresh.
      if (contractDirs.includes("paylink_email")) {
        await refreshZkJwtVkeyHash()
      }

      const { classIds } = await compilePaylinks(contractDirs)

      for (const contractDir of contractDirs) {
        const contractName = contractDir.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
        const classId = classIds[contractName]
        if (!classId) continue

        results.push({
          contractName: contractName as DeployableContract,
          address: classId,
          artifactHash: "",
          skipped: false,
        })
      }

      // Keep @obsidion/core/constants in sync. Without this, partial deploys
      // that compile paylinks but don't trigger the USDC/oidcKeyRegistry
      // auto-refresh hook leave the snapshot stale.
      await refreshPaylinkClassIdSnapshot()

      console.log("   ✅ Paylink compile + snapshot refresh complete")
    } catch (error) {
      console.warn(
        `   ⚠️  Paylink compile failed: ${error instanceof Error ? error.message : error}`,
      )
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Summary
  // ─────────────────────────────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("📊 Deployment Summary")
  console.log("=".repeat(60))
  console.log(`   Network: ${network}`)
  console.log(`   Version: ${version}`)
  console.log(`   Admin: ${adminAddress.toString()}`)
  console.log("")

  const deployed = results.filter((r) => !r.skipped)
  const skipped = results.filter((r) => r.skipped)

  if (deployed.length > 0) {
    console.log(`   ✅ Deployed (${deployed.length}):`)
    for (const r of deployed) {
      console.log(`      - ${r.contractName}: ${r.address}`)
    }
  }

  if (skipped.length > 0) {
    console.log(`   ⏭️  Skipped (${skipped.length}):`)
    for (const r of skipped) {
      console.log(`      - ${r.contractName}: ${r.reason}`)
    }
  }

  if (errors.length > 0) {
    console.log(`   ❌ Errors (${errors.length}):`)
    for (const e of errors) {
      console.log(`      - ${e.contractName}: ${e.error}`)
    }
  }

  console.log("")
  console.log(`   Registry: ${registryPath}`)
  console.log("=".repeat(60))

  // No post-deploy paylink refresh: class ids are a pure function of the Noir
  // source, so a token/registry redeploy never changes them. Class ids are
  // refreshed only when the source itself changes, via `--recompilePaylinks`.

  return {
    network,
    version,
    adminAccount: adminAddress.toString(),
    results,
    errors,
  }
}
