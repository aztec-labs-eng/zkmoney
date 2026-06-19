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
import { execFileSync } from "child_process"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { Account, AccountWithSecretKey } from "@aztec/aztec.js/account"
import { FeePaymentMethod, FeeJuicePaymentMethodWithClaim } from "@aztec/aztec.js/fee"
import { ContractInitializationStatus } from "@aztec/aztec.js/wallet"
import { GasSettings } from "@aztec/stdlib/gas"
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
  IdentityRegistryService,
  TokenService,
  ContractName,
  ObsidionFeeJuicePaymentMethod,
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
  OXIDE_ENV_PROFILES,
  TESTNET_NODE_URL,
} from "@obsidion/core/constants"
import type { OxideEnvProfile } from "@obsidion/core/types"
import { FPCDeployer } from "../fees/src/FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "../fees/src/FeeJuiceBridgeHandler.js"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { OidcKeyRegistryServer } from "../email-registry/src/services/OidcKeyRegistryServer.js"
import { FPCManager } from "../fees/src/FPCManager.js"
import {
  DeployOptions,
  DeployableContract,
  NetworkType,
  ContractInfoByVersion,
  DeploymentResult,
  DeploymentSummary,
} from "./deploy.types.js"
import { assertFpcPassword } from "./secrets/assertFpcPassword.js"
import dotenv from "dotenv"
dotenv.config()

// ─────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────

const DEFAULT_REGISTRY_PATH = "./address-registry/deployed-contracts.json"

type SandboxNitroDeployment = Awaited<
  ReturnType<typeof import("@obsidion/l1-bridge").deployBridgeContractsWithRealNitro>
>
type SandboxLocalTeeSigner = Awaited<
  ReturnType<typeof import("../bridge-relayer/src/tee/index.js").LocalTEESignerClient.fromEnv>
>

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
    nodeUrl: "", // TBD
    l1RpcUrl: "", // TBD
    l1ChainId: L1_CHAIN_ID.MAINNET,
  },
} as const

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
            AztecAddress.fromString(address),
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
  }

  // Write locally, then checkpoint to S3 on CI so each contract is durable on save.
  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved ${contractName} to registry`)
  checkpointRegistryToS3(registryPath, options.version)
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

/**
 * Save L1 contract addresses to the registry's top-level `l1Addresses`
 * section, keyed by network, merging over existing slots.
 *
 * On testnet+ only the obsidion-owned slots (factory, resolver) may be
 * written — the oxide-owned slots (token, portal) are sync-from-oxide's
 * property (the runtime reads them from the manifest; the file slots are
 * only the fallback tier). On sandbox the full locally-deployed set is
 * written, since the local anvil stack is obsidion-deployed end to end.
 */
function saveL1Addresses(
  network: string,
  addresses: { factory: string; token?: string; portal?: string; resolver?: string },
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

  const l1Addresses = (registry.l1Addresses as Record<string, unknown>) || {}
  const existing = (l1Addresses[network] as Record<string, unknown>) || {}
  l1Addresses[network] = { ...existing, ...addresses }
  registry.l1Addresses = l1Addresses

  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved L1 addresses for ${network} to registry`)
}

/**
 * Setup fee payment method for deployments
 *
 * Priority:
 * 1. Use our existing FPC from registry if available (with ObsidionFeeJuicePaymentMethod)
 * 2. Use Aztec's existing Sponsored FPC as fallback for bootstrap
 *
 * NOTE: Aztec's FPC is only used for bootstrap operations (admin account, our FPC deployment).
 * Once our FPC is deployed, we switch to ObsidionFeeJuicePaymentMethod.
 */
async function setupFeePaymentMethod(
  wallet: ObsidionWalletBackend,
  fpcDeployer: FPCDeployer,
  contractService: ContractService,
  options: DeployOptions,
): Promise<FeePaymentMethod | undefined> {
  // 1. Try to use our existing FPC from the registry
  const existingOurFPC = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (existingOurFPC) {
    console.log(`Using existing Sponsored FPC from registry: ${existingOurFPC}`)

    // Register it with PXE so it can be used
    try {
      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
      const instance = await wallet.node.getContract(existingOurFPC)
      if (instance) {
        await wallet.pxe.registerContract({ instance, artifact })
        wallet.setOwnSponsorFPCAddress(existingOurFPC)

        // Use ObsidionFeeJuicePaymentMethod for our FPC (correct class!)
        const gasSettings = GasSettings.fallback({
          maxFeesPerGas: await wallet.node.getCurrentMinFees(),
        })
        return new ObsidionFeeJuicePaymentMethod(existingOurFPC, gasSettings)
      }
    } catch (error) {
      console.warn(`Could not register existing FPC, will use Aztec's FPC for bootstrap`)
    }
  }

  // 2. Bootstrap: Use Aztec's existing Sponsored FPC
  // NOTE: Do NOT set wallet.setOwnSponsorFPCAddress here - that's only for our FPC
  console.log("No existing FPC found, using Aztec's Sponsored FPC for bootstrap...")
  try {
    const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
      options.sponsoredFpcAddress,
    )
    return paymentMethod
  } catch (error) {
    if (options.network === Network.SANDBOX) {
      // Sandbox: SponsoredFPC might not be registered with PXE yet — register it manually
      console.log("Registering sandbox SponsoredFPC...")
      const { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } = await import(
        "@obsidion/sdk"
      )
      const instance = await getSponsoredFPCInstance()
      const { SponsoredFPCContract } = await import("@aztec/noir-contracts.js/SponsoredFPC")
      await wallet.pxe.registerContract({ instance, artifact: SponsoredFPCContract.artifact })
      return await getSponsoredFeePaymentMethod(wallet.pxe)
    }
    throw error
  }
}

// Amount of fee juice to bridge to the admin account on its first deploy.
// Must cover: admin's own deploy tx + deploying sponsorFPC + bridging FJ to sponsorFPC
// + a few more contract deploys before sponsorFPC takes over fee payment.
const ADMIN_BOOTSTRAP_FEE_JUICE = 1000n * 10n ** 18n

/**
 * Bootstrap the admin account WITHOUT depending on Aztec's SponsoredFPC.
 *
 * The classic flow funds admin by routing its deploy tx through Aztec's canonical
 * SponsoredFPC — which (a) doesn't exist on mainnet and (b) on testnet drifts
 * between releases, requiring a matching artifact we often don't have. Both
 * problems go away if admin pays for its own deployment by claiming a bridged
 * L1→L2 fee-juice message in the same tx that deploys it.
 *
 * Flow:
 *   1. Derive admin's deterministic future address from (secret, salt, signingKey).
 *   2. If already initialized on-chain: load & return (idempotent).
 *   3. Else: bridge `ADMIN_BOOTSTRAP_FEE_JUICE` from L1 to admin's future address.
 *   4. Deploy admin with `FeeJuicePaymentMethodWithClaim` — the deploy tx both
 *      claims the bridged message (crediting admin with fee juice) and pays its
 *      own fee from that same balance.
 *
 * Sandbox specifics: `bridgeHandler.bridge(..., mint=true, account)` mints fee
 * juice on L1 then sends empty L2 txs via `account` to advance blocks so the
 * L1→L2 message becomes consumable. We use a pre-funded sandbox test account
 * as that block-advancer. On testnet/mainnet block advancement is wall-clock
 * (real sequencer), so no block-advancer account is needed.
 */
async function bootstrapAdminAccount(
  wallet: ObsidionWalletBackend,
  adminSecretKey: Fr,
  adminSalt: Fr,
  adminSigningKey: Fq | undefined,
  bridgeHandler: FeeJuiceBridgeHandler,
  isSandbox: boolean,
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

  console.log(`   Admin not deployed, self-bootstrapping via bridged fee juice...`)

  // Sandbox needs a pre-funded account to send block-advancing empty txs
  // between L1 bridge tx and admin deploy (Aztec sandbox only mines blocks when
  // there are txs to include). Testnet/mainnet sequencers advance on wall-clock
  // so no block-advancer is required (mint=false → bridgeHandler.bridge skips
  // the sendEmptyTxs path entirely and just retries until the archiver syncs).
  let blockAdvancer: Account | undefined
  if (isSandbox) {
    const { getInitialTestAccountsData } = await import("@aztec/accounts/testing")
    const accountsData = await getInitialTestAccountsData()
    // getAdminAccount loads an already-deployed Schnorr account (registers the
    // instance on PXE, adds to wallet accounts). Sandbox pre-deploys these test
    // accounts with fee juice, so this one is funded and can send empty txs.
    blockAdvancer = await wallet.getAdminAccount(
      accountsData[0].secret,
      accountsData[0].salt,
      accountsData[0].signingKey,
    )
  }

  console.log(`   Bridging ${ADMIN_BOOTSTRAP_FEE_JUICE} fee juice to admin...`)
  const bridgeResult = await bridgeHandler.bridge(
    ADMIN_BOOTSTRAP_FEE_JUICE,
    adminAddress,
    isSandbox, // mint on L1 for sandbox only
    300,
    blockAdvancer,
  )
  console.log(`   Bridge message synced: ${bridgeResult.messageHash}`)

  const claimPaymentMethod = new FeeJuicePaymentMethodWithClaim(adminAddress, {
    claimAmount: bridgeResult.claimAmount,
    claimSecret: bridgeResult.claimSecret,
    messageLeafIndex: bridgeResult.messageLeafIndex,
  })

  // createAdminAccount is idempotent on PXE registration (our admin is already
  // registered via the earlier getAdminAccount call), and will execute the
  // deploy tx since metadata says not-initialized. Once it returns, the same
  // adminAccount handle from the earlier load is valid to send txs with.
  await wallet.createAdminAccount(adminSecretKey, adminSalt, adminSigningKey, claimPaymentMethod)
  console.log(`   Admin deployed, fee juice claimed in same tx.`)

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
        gasSettings: GasSettings.fallback({
          maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(2),
        }),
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
        gasSettings: GasSettings.fallback({
          maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(2),
        }),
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
 * ULT-79: the vkey hash is no longer a baked global in `paylink_email` (it is a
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
 * mismatch). Callers decide whether to catch (Step G best-effort) or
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
    //    @obsidion/core/constants. ULT-79 moved the vkey hash out of the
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
      "// .deposit binds it per paylink (ULT-79); the SDK reads it to supply the deposit\n" +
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
 * Patch Noir sources with the given addresses, compile all paylink contracts,
 * and update class IDs in PaylinkService.ts + email-registry constants.
 *
 * This is the shared core used by both `--recompilePaylinks` (offline) and
 * the normal deploy flow (Steps G + Paylink Direct).
 *
 * @param usdcAddress - Token address to patch into paylink_note lib
 * @param contractDirs - Which paylink contract dirs to compile (e.g. ["paylink_email", "paylink_direct"])
 *
 * ULT-79: the OIDC key registry address is no longer baked into paylink_email
 * (it is a runtime per-deposit arg), so TOKEN_ADDRESS in paylink_note is the
 * only address patched here.
 */
async function patchAndCompilePaylinks(
  usdcAddress: string | undefined,
  contractDirs: string[],
): Promise<PaylinkCompileResult> {
  const { readFileSync: readFs, writeFileSync: writeFs } = await import("fs")
  const { resolve } = await import("path")
  const { execSync } = await import("child_process")
  const { loadContractArtifact } = await import("@aztec/stdlib/abi")
  const { getContractClassFromArtifact } = await import("@aztec/stdlib/contract")
  const { fileURLToPath } = await import("url")
  const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

  // Patch a hardcoded address in a Noir source file. Fails loudly if the pattern
  // doesn't match — a silent miss means the compiled artifact embeds a stale
  // address and every call to the affected contract fails at runtime with
  // "No contract instance found for address …".
  const patchAddress = (args: {
    label: string
    filePath: string
    pattern: RegExp
    replacement: string
    newAddress: string
  }) => {
    const source = readFs(args.filePath, "utf-8")
    const globalFlags = args.pattern.flags.includes("g")
      ? args.pattern.flags
      : args.pattern.flags + "g"
    const matches = [...source.matchAll(new RegExp(args.pattern, globalFlags))]
    if (matches.length === 0) {
      throw new Error(
        `patchAndCompilePaylinks: could not find ${args.label} declaration in ${args.filePath}. ` +
          `Expected pattern: ${args.pattern}. Did the Noir source format change?`,
      )
    }
    // Exactly one match required: `replace` below patches only the first
    // occurrence, so a second match (e.g. a commented-out old declaration)
    // would leave the real global stale while the compile bakes the wrong
    // address into every paylink artifact — undetectably, since the
    // freshness checker reads the same first match.
    if (matches.length > 1) {
      throw new Error(
        `patchAndCompilePaylinks: found ${matches.length} ${args.label} declarations in ` +
          `${args.filePath} — expected exactly one. Remove the duplicate before recompiling.`,
      )
    }
    writeFs(args.filePath, source.replace(args.pattern, args.replacement))
    console.log(`   Patched ${args.label} → ${args.newAddress}`)
  }

  // 1. Patch TOKEN_ADDRESS in paylink_note lib (affects all paylink contracts)
  if (usdcAddress) {
    patchAddress({
      label: "TOKEN_ADDRESS",
      filePath: resolve(repoRoot, "packages/contracts/contracts/libs/paylink_note/src/lib.nr"),
      pattern:
        /pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field\(\s*[0-9a-fA-Fx]+,?\s*\);/,
      replacement: `pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field(\n    ${usdcAddress},\n);`,
      newAddress: usdcAddress,
    })
  } else {
    console.warn("   ⚠️  Skipping TOKEN_ADDRESS patch — no USDC address resolved")
  }

  // 2. Compile contracts and collect class IDs
  // Map contract dir → the camelCase key used in EXPECTED_PAYLINK_CLASS_IDS.
  // Naive `replace(/_([a-z])/g, c => c.toUpperCase())` mangled `paylink_zkp_name`
  // to `paylinkZkpName`, but the source file uses `paylinkZKPName`, so the
  // regex replace at step 4 silently skipped it on every recompile.
  const CONTRACT_DIR_TO_NAME: Record<string, string> = {
    paylink_email: "paylinkEmail",
    paylink_direct: "paylinkDirect",
    paylink_twitter: "paylinkTwitter",
    paylink_zkp_name: "paylinkZKPName",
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
        `patchAndCompilePaylinks: unknown contract dir "${contractDir}". ` +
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
    { dir: "paylink_twitter", pascal: "PaylinkTwitter", key: "paylinkTwitter" as ContractName },
    { dir: "paylink_zkp_name", pascal: "PaylinkZKPName", key: "paylinkZKPName" as ContractName },
  ]
  const TOKEN_ARTIFACT = resolve(
    repoRoot,
    "packages/contracts/src/artifacts/target/asserted_token_contract/asserted_token_contract-AssertedToken.json",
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
        `refreshPaylinkClassIdSnapshot: asserted_token_contract artifact not found at ${TOKEN_ARTIFACT} ` +
          `and no prior EXPECTED_TOKEN_CLASS_ID exists. Run a full deploy or recompile.`,
      )
    }
    console.log(`   asserted_token_contract: artifact missing, preserving prior snapshot value`)
    token = prior
  }

  // Generate new section. Sort paylink keys alphabetically (matching the
  // initial layout) so reordering doesn't churn the diff.
  const sortedKeys: ContractName[] = (
    ["paylinkDirect", "paylinkEmail", "paylinkTwitter", "paylinkZKPName"] as ContractName[]
  ).filter((k) => paylinks[k] !== undefined)
  const paylinkLines = sortedKeys.map((k) => `  ${k}: "${paylinks[k]}",`).join("\n")
  const newSection =
    PAYLINK_CLASS_IDS_BEGIN +
    "\n" +
    "// AUTO-GENERATED by packages/backend/src/deploy.ts (recompilePaylinks /\n" +
    "// default-deploy auto-refresh). Do NOT add imports or runtime\n" +
    "// computation inside this section — the regenerator rewrites it\n" +
    "// verbatim and only inert literals survive. Edit values via\n" +
    "// `pnpm tsx packages/backend/scripts/deploy.ts --network testnet\n" +
    "// --version <v> --recompilePaylinks` (or by redeploying USDC /\n" +
    "// oidcKeyRegistry, which auto-triggers the same refresh).\n" +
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
 * Freshness guard for --recompilePaylinks: the recompile bakes the registry
 * file's token address into paylink bytecode, but oxide can roll the l2 token
 * WITHOUT any obsidion deploy (the auto-refresh at the end of deployContracts
 * only fires on obsidion-initiated redeploys). A stale local file would bake
 * the dead token and report success — a silent footgun.
 *
 * Resolution: OXIDE_ENV_REGISTRY_URL + OXIDE_VERSION env pair when both set
 * (both-or-neither; useful for validating against staging.json pre-cutover),
 * else OXIDE_ENV_PROFILES[network] from core — read DIRECTLY, not via
 * resolveOxideEnvProfile, whose addressRegistryURL === "" rule exists to keep
 * the deploy-time ADDRESS OVERLAY off; this guard deliberately consults the
 * manifest for comparison only, the file stays the single source the
 * recompile reads. No profile (sandbox / mainnet) → guard skipped, behavior
 * byte-identical to before.
 *
 * Checks the assertedToken slot — the single token contract identity
 * (the legacy USDC slot/identity was removed; "USDC" is a display symbol).
 */
async function assertPaylinkTokenFreshAgainstManifest(
  network: Network,
  versionData: Record<string, any>,
): Promise<void> {
  const envUrl = process.env.OXIDE_ENV_REGISTRY_URL
  const envVersion = process.env.OXIDE_VERSION
  let profile: OxideEnvProfile | undefined
  if (envUrl || envVersion) {
    if (!envUrl || !envVersion) {
      throw new Error(
        "OXIDE_ENV_REGISTRY_URL and OXIDE_VERSION must be set together (or neither) — " +
          "a half-configured override silently reading the wrong manifest is worse than a crash.",
      )
    }
    profile = { manifestUrl: envUrl, version: envVersion }
  } else {
    profile = OXIDE_ENV_PROFILES[network]
  }
  if (!profile) return

  console.log(`   🔎 Freshness guard: ${profile.manifestUrl} (version ${profile.version})`)
  const response = await fetch(profile.manifestUrl, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) {
    throw new Error(
      `oxide manifest fetch failed: HTTP ${response.status} from ${profile.manifestUrl}`,
    )
  }
  const manifest = (await response.json()) as any
  const manifestL2Token: unknown = manifest?.versions?.[profile.version]?.current?.l2Token
  if (typeof manifestL2Token !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(manifestL2Token)) {
    throw new Error(
      `oxide manifest at ${profile.manifestUrl} has no well-formed versions.${profile.version}.current.l2Token`,
    )
  }

  for (const slot of ["assertedToken"] as const) {
    const fileValue: unknown = versionData[slot]?.address?.[network]
    if (typeof fileValue === "string" && fileValue !== "" && fileValue !== manifestL2Token) {
      throw new Error(
        `registry file is stale vs oxide manifest: ${slot}.address.${network} is ${fileValue} ` +
          `but the manifest's l2Token is ${manifestL2Token}. ` +
          `Run \`pnpm sync\` in packages/backend/address-registry first, then re-run --recompilePaylinks.`,
      )
    }
  }
}

/**
 * Recompile all paylink contracts offline using addresses from the registry.
 * No wallet, PXE, or on-chain transactions needed.
 */
async function recompilePaylinksOffline(options: DeployOptions): Promise<DeploymentSummary> {
  const { network, version } = options
  const registryPath = options.registryPath ?? DEFAULT_REGISTRY_PATH

  console.log(`\n🔄 Recompiling paylink contracts for ${network}...`)

  // Read addresses from registry
  if (!existsSync(registryPath)) {
    throw new Error(`Registry file not found at ${registryPath}`)
  }
  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as ContractInfoByVersion
  const versionData = registry[version]
  if (!versionData) {
    throw new Error(`No data for version ${version} in registry`)
  }

  // U9: the consolidated assertedToken slot is the single token source.
  const usdcAddress = (versionData.assertedToken as any)?.address?.[network]

  if (!usdcAddress) {
    throw new Error(`No assertedToken address found in registry for ${network}/${version}`)
  }

  // Abort before any compile work if the file's token slots disagree with
  // oxide's live manifest (an oxide-initiated roll the file hasn't synced).
  await assertPaylinkTokenFreshAgainstManifest(network, versionData as Record<string, any>)
  console.log(`   Token (assertedToken) address: ${usdcAddress}`)

  // Three-step refresh chain:
  //   1. refreshZkJwtVkeyHash() — regenerate the ZKJWT_VKEY_HASH constant +
  //      committed vk (no longer baked into paylink_email bytecode; ordering vs
  //      the compile no longer matters for class ids, but it keeps Check D's
  //      constant/vk pairing fresh in the same pass).
  //   2. patchAndCompilePaylinks(allFour) — patch TOKEN_ADDRESS and compile.
  //   3. refreshPaylinkClassIdSnapshot() — write the auto-gen section in core.
  // Skipping step 3 means consumers (mobile, email-registry) keep asserting
  // against the prior class-id snapshot.
  await refreshZkJwtVkeyHash()
  const allPaylinks = ["paylink_email", "paylink_direct", "paylink_twitter", "paylink_zkp_name"]
  const { classIds } = await patchAndCompilePaylinks(usdcAddress, allPaylinks)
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

  if (!l1RpcUrl) {
    throw new Error(
      `L1 RPC URL is not configured for network=${network}. Set L1_RPC_URL in env (or pass ` +
        `--l1RpcUrl). Alchemy/Infura URLs carry private API keys and must not be hardcoded.`,
    )
  }
  const registryPath = options.registryPath ?? DEFAULT_REGISTRY_PATH
  const timeout = options.timeout ?? (network === Network.SANDBOX ? undefined : TESTNET_TIMEOUT)

  // Network-specific env vars for email configuration
  const googleClientId =
    options.googleClientId ??
    (network === Network.SANDBOX
      ? process.env.GOOGLE_CLIENT_ID_SANDBOX
      : process.env.GOOGLE_CLIENT_ID_TESTNET) ??
    process.env.GOOGLE_CLIENT_ID

  const emailRegistryUrl =
    options.emailRegistryUrl ??
    (network === Network.SANDBOX
      ? process.env.EMAIL_REGISTRY_URL_SANDBOX
      : process.env.EMAIL_REGISTRY_URL_TESTNET) ??
    process.env.EMAIL_REGISTRY_URL ??
    EMAIL_REGISTRY_URL

  const useHardcodedArtifact = process.env.USE_HARDCODED_ARTIFACT === "true"
  const useLocalArtifactForToken = process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN === "true"

  console.log(`\n🚀 Starting deployment to ${network}...`)
  console.log(`   Version: ${version}`)
  console.log(`   Node URL: ${nodeUrl}`)

  const results: DeploymentResult[] = []
  const errors: Array<{ contractName: string; error: string }> = []

  // ─────────────────────────────────────────────────────────────
  // A. Initialization
  // ─────────────────────────────────────────────────────────────

  console.log("\n📦 Step A: Initializing...")

  // Create Aztec node and wallet
  const node = createAztecNodeClient(nodeUrl)
  // proverEnabled: true only for testnet/mainnet (sandbox uses simulated proofs)
  const proverEnabled = network !== Network.SANDBOX
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })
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
  // Hoisted above Step C so the admin self-bootstrap path can bridge fee juice
  // to admin before its deploy tx. Step D / D2 reuse this same handler.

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

  // ─────────────────────────────────────────────────────────────
  // C. Admin Account Setup (self-bootstrap, no external FPC)
  // ─────────────────────────────────────────────────────────────

  console.log("\n👤 Step C: Setting up admin account...")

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
    bridgeHandler,
    network === Network.SANDBOX,
  )
  console.log(`   Admin account: ${adminAddress.toString()}`)

  // Save admin account to registry
  const adminArtifactHash = (await computeArtifactHash(SchnorrAccountContractArtifact)).toString()
  saveDeploymentProgress("adminAccount", adminAddress.toString(), adminArtifactHash, options)

  // If our sponsorFPC was previously deployed (registry has it), hydrate it on
  // the wallet so downstream `getDefaultSendOptions` returns
  // ObsidionFeeJuicePaymentMethod(sponsorFPC). Without this, partial re-deploys
  // (e.g. `--includes assertedToken,oidcKeyRegistry`) that skip Step D would leave the
  // wallet thinking it has no fee payer and throw on every downstream tx.
  const existingSponsorFPC = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (existingSponsorFPC) {
    try {
      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
      const instance = await wallet.node.getContract(existingSponsorFPC)
      if (instance) {
        await wallet.pxe.registerContract({ instance, artifact })
        wallet.setOwnSponsorFPCAddress(existingSponsorFPC)
        console.log(`   Using existing sponsorFPC at ${existingSponsorFPC.toString()}`)
      }
    } catch (err) {
      console.warn(`   Could not hydrate existing sponsorFPC: ${err}`)
    }
  }

  // If ownSponsorFPCAddress is set, subsequent txs default to
  // ObsidionFeeJuicePaymentMethod(sponsorFPC) via `wallet.getDefaultSendOptions`.
  // Otherwise (first-ever deploy), Step D below will deploy + fund sponsorFPC
  // and set ownSponsorFPCAddress at its end. Between Step C and that point,
  // leaving feePaymentMethod undefined means `{ from: adminAddress }` flows
  // through to BaseWallet.completeFeeOptions, which defaults the account
  // entrypoint to PREEXISTING_FEE_JUICE (admin pays from its own FJ balance).
  let feePaymentMethod: FeePaymentMethod | undefined = undefined

  // Shared FPC infrastructure (used by Step D and D2, reuses bridgeHandler above)
  let fpcManager: FPCManager | undefined

  // ─────────────────────────────────────────────────────────────
  // D. Sponsored FPC Deployment (Both sandbox and testnet)
  // ─────────────────────────────────────────────────────────────

  // Always deploy our own FPC for consistency across environments.
  // This ensures ObsidionFeeJuicePaymentMethod works everywhere.
  const shouldDeployOurFPC = shouldDeploy("sponsorFPC", options)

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

    // NOTE: --force does NOT affect sponsorFPC because:
    // - Sandbox has limited fee juice supply for minting (one-time only)
    // - Redeploying sponsorFPC requires fresh fee juice bridging which will fail
    // If you need to deploy a modified sponsorFPC, restart the sandbox and redeploy everything.
    if (existingFPCInRegistry && fpcExistsOnChain && options.forceRedeploy) {
      console.log(`\n📦 Step D: Sponsored FPC already exists at ${existingFPCInRegistry}`)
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
    } else if (!existingFPCInRegistry || !fpcExistsOnChain) {
      // Deploy if: no registry entry OR registry has stale address (sandbox was restarted)
      if (existingFPCInRegistry && !fpcExistsOnChain) {
        console.log(
          `\n📦 Step D: Sponsored FPC in registry (${existingFPCInRegistry}) not found on-chain`,
        )
        console.log(`   📝 Sandbox was likely restarted. Deploying fresh FPC...`)
      } else {
        console.log("\n📦 Step D: Deploying Sponsored FPC...")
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

        const ourFPC = await fpcManager.deploySponsoredFPCWithFunding({
          network,
          existingSponsoredPaymentMethod: feePaymentMethod,
          bridgeTimeoutSeconds: network === Network.SANDBOX ? 120 : 600,
        })

        // Set our FPC on wallet - subsequent operations will use wallet's default
        // (ObsidionFeeJuicePaymentMethod via getDefaultSendOptions)
        wallet.setOwnSponsorFPCAddress(ourFPC.address)
        // Clear feePaymentMethod - createSendOptions/createDeployOptions will use wallet defaults
        feePaymentMethod = undefined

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
      }
    } else {
      // existingFPCInRegistry && fpcExistsOnChain && !forceRedeploy
      console.log(
        `\n📦 Step D: Sponsored FPC already exists at ${existingFPCInRegistry}, skipping...`,
      )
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

  // ─────────────────────────────────────────────────────────────
  // D2. ObsidionFPC Deployment
  // ─────────────────────────────────────────────────────────────

  const shouldDeployObsidionFPC = shouldDeploy(DEFAULT_CONTRACTS.obsidionFPC, options)

  if (shouldDeployObsidionFPC) {
    // Ensure Aztec's deterministic SponsoredFPC is registered with PXE
    // (needed by sendEmptyTxs which uses it internally for block advancement)
    try {
      const { getSponsoredFPCInstance } = await import("@obsidion/sdk")
      const { SponsoredFPCContract } = await import("@aztec/noir-contracts.js/SponsoredFPC")
      const sponsoredInstance = await getSponsoredFPCInstance()
      await wallet.pxe.registerContract({
        instance: sponsoredInstance,
        artifact: SponsoredFPCContract.artifact,
      })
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
      console.log(`\n📦 Step D2: ObsidionFPC already exists at ${existingObsidionFPC}, skipping...`)
      results.push({
        contractName: DEFAULT_CONTRACTS.obsidionFPC,
        address: existingObsidionFPC.toString(),
        artifactHash: "",
        skipped: true,
        reason: "Already deployed",
      })
    } else {
      if (existingObsidionFPC && obsidionFpcExistsOnChain && !obsidionFPCArtifactMatches) {
        console.log(
          `\n📦 Step D2: ObsidionFPC artifact changed for ${existingObsidionFPC}; deploying fresh instance...`,
        )
      } else if (existingObsidionFPC && !obsidionFpcExistsOnChain) {
        console.log(
          `\n📦 Step D2: ObsidionFPC in registry (${existingObsidionFPC}) not found on-chain`,
        )
        console.log(`   📝 Sandbox was likely restarted. Deploying fresh ObsidionFPC...`)
      } else {
        console.log("\n📦 Step D2: Deploying ObsidionFPC...")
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

        // Use our own funded SponsorFPC as fee payer (feePaymentMethod was cleared after Step D)
        const ownFpcAddress = wallet.getOwnSponsorFPCAddress()
        let obsidionFpcFeeMethod: FeePaymentMethod | undefined = feePaymentMethod
        if (!obsidionFpcFeeMethod && ownFpcAddress) {
          obsidionFpcFeeMethod = new ObsidionFeeJuicePaymentMethod(
            ownFpcAddress,
            GasSettings.fallback({ maxFeesPerGas: await wallet.node.getCurrentMinFees() }),
          )
        }

        const obsidionFPC = await fpcManager.deployAndFundObsidionFPC(
          certChainVkeyHash,
          certChainRootCaHash,
          {
            network,
            existingSponsoredPaymentMethod: obsidionFpcFeeMethod,
            bridgeTimeoutSeconds: network === Network.SANDBOX ? 120 : 600,
          },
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

  // ─────────────────────────────────────────────────────────────
  // D3. PasswordFPC Deployment (testnet+ only — the relayer + JWK
  // cron consumers are sandbox-exempt, and sandbox deploys don't
  // carry FPC_PASSWORD)
  // ─────────────────────────────────────────────────────────────

  const shouldDeployPasswordFPC =
    shouldDeploy(DEFAULT_CONTRACTS.passwordFPC, options) && network !== Network.SANDBOX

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
      console.log(`\n📦 Step D3: PasswordFPC already exists at ${existingPasswordFPC}, skipping...`)
      // NOTE: artifact-hash idempotency does NOT detect a changed FPC_PASSWORD (the password is
      // an immutable constructor arg, not part of the artifact). If the secret was rotated,
      // redeploy with --force; otherwise the on-chain password will diverge from consumers'.
      results.push({
        contractName: DEFAULT_CONTRACTS.passwordFPC,
        address: existingPasswordFPC.toString(),
        artifactHash: "",
        skipped: true,
        reason: "Already deployed",
      })
    } else {
      if (existingPasswordFPC && passwordFpcExistsOnChain && !passwordFPCArtifactMatches) {
        console.log(
          `\n📦 Step D3: PasswordFPC artifact changed for ${existingPasswordFPC}; deploying fresh instance...`,
        )
      } else if (existingPasswordFPC && !passwordFpcExistsOnChain) {
        console.log(
          `\n📦 Step D3: PasswordFPC in registry (${existingPasswordFPC}) not found on-chain`,
        )
        console.log(`   📝 Deploying fresh PasswordFPC...`)
      } else {
        console.log("\n📦 Step D3: Deploying PasswordFPC...")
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

        // Pay the one-time deploy with our own funded SponsorFPC (feePaymentMethod was cleared
        // after Step D) — reconstruct it from the wallet's own FPC address, as Step D2 does.
        const ownFpcAddress = wallet.getOwnSponsorFPCAddress()
        let passwordFpcFeeMethod: FeePaymentMethod | undefined = feePaymentMethod
        if (!passwordFpcFeeMethod && ownFpcAddress) {
          passwordFpcFeeMethod = new ObsidionFeeJuicePaymentMethod(
            ownFpcAddress,
            GasSettings.fallback({ maxFeesPerGas: await wallet.node.getCurrentMinFees() }),
          )
        }

        const passwordFPC = await fpcManager.deployAndFundPasswordFPC(password, {
          network,
          existingSponsoredPaymentMethod: passwordFpcFeeMethod,
          // Step D3 is testnet+ only (gated above), so the longer testnet bridge timeout applies.
          bridgeTimeoutSeconds: 600,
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

        console.log(`   ✅ PasswordFPC deployed at: ${passwordFPC.address.toString()}`)
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(`   ❌ Failed to deploy PasswordFPC: ${errorMsg}`)
        errors.push({ contractName: DEFAULT_CONTRACTS.passwordFPC, error: errorMsg })
      }
    }
  }

  // After Step D/D2, our FPC should be set on wallet (either from registry or newly deployed).
  // Clear feePaymentMethod - subsequent operations will use wallet.getDefaultSendOptions().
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
  // E. Contract Deployments
  // ─────────────────────────────────────────────────────────────

  console.log("\n📦 Step E: Deploying contracts...")

  // Helper to deploy a contract with idempotency check
  const deployIfNeeded = async (
    contractName: DeployableContract,
    deployFn: () => Promise<{ address: AztecAddress }>,
    getArtifact: () => Promise<ContractArtifact>,
  ): Promise<void> => {
    if (!shouldDeploy(contractName, options)) {
      return
    }

    // Idempotency check
    if (!options.forceRedeploy) {
      const existing = await contractService.getContractAddress(contractName as ContractName)
      if (existing) {
        console.log(`   ${contractName} already deployed at ${existing}, skipping...`)
        results.push({
          contractName,
          address: existing.toString(),
          artifactHash: "",
          skipped: true,
          reason: "Already deployed",
        })
        return
      }
    }

    try {
      console.log(`   Deploying ${contractName}...`)
      const { address } = await deployFn()
      const artifact = await getArtifact()
      const artifactHash = (await computeArtifactHash(artifact)).toString()

      saveDeploymentProgress(contractName, address.toString(), artifactHash, options)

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

  // // Identity Registry
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.identityRegistry,
  //   async () => {
  //     const service = new IdentityRegistryService(wallet, adminAccount)
  //     const contract = await service.deployIdentityRegistry()
  //     return { address: contract.address }
  //   },
  //   () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.identityRegistry),
  // )

  // OIDC key registry
  let oidcKeyRegistryAddress: AztecAddress | null = null
  await deployIfNeeded(
    DEFAULT_CONTRACTS.oidcKeyRegistry,
    async () => {
      if (!googleClientId || !emailRegistryUrl) {
        throw new Error("GOOGLE_CLIENT_ID or EMAIL_REGISTRY_URL is not set")
      }

      const networkId =
        (await (await wallet.node.getBlock(BlockNumber(1)))?.hash())?.toString() || ""

      const emailRegistryServer = new OidcKeyRegistryServer(
        wallet,
        adminAccount,
        networkId,
        contractService,
      )

      const contract = await emailRegistryServer.deployOidcKeyRegistry()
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
      )

      return { address: contract.address }
    },
    () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.oidcKeyRegistry),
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
  // F0. Deploy L1 bridge infrastructure
  // ─────────────────────────────────────────────────────────────

  let l1PortalAddress = options.portalAddress
  let l1TokenAddress: string | undefined
  let l1FactoryAddress: string | undefined
  let sandboxNitroDeployment: SandboxNitroDeployment | undefined
  let sandboxTeeSigner: SandboxLocalTeeSigner | undefined

  // Load existing L1 addresses from local registry file (the remote ContractService
  // registry may not have L1 addresses, so read directly from the JSON file).
  // Skip when --force + --deployL1 so that L1 contracts get redeployed fresh.
  const skipL1Load = options.forceRedeploy && options.deployL1
  try {
    const regPath = options.registryPath || DEFAULT_REGISTRY_PATH
    const regData = JSON.parse(readFileSync(regPath, "utf8"))
    const l1Addrs = regData?.l1Addresses?.[network]
    if (l1Addrs && !skipL1Load) {
      if (!l1PortalAddress && l1Addrs.portal) l1PortalAddress = l1Addrs.portal
      if (!l1TokenAddress && l1Addrs.token) l1TokenAddress = l1Addrs.token
      if (!l1FactoryAddress && l1Addrs.factory) l1FactoryAddress = l1Addrs.factory
    }
  } catch {}

  // Step F0 is per-network:
  //   - SANDBOX: deploy the FULL local L1 stack (MockERC20 + TEEPortal +
  //     StealthDepositFactory) on anvil and mint test tokens — the local
  //     environment is obsidion-deployed end to end (mocked enclave signer).
  //   - testnet+: deploy ONLY the StealthDepositFactory, the single
  //     obsidion-owned L1 contract. The L1 token and TEEPortal are
  //     oxide-owned: their addresses arrive via oxide's env-registry
  //     manifest (runtime) and sync-from-oxide (registry-file fallback
  //     slots); obsidion tooling must never deploy them on shared networks.
  const isSandbox = network === Network.SANDBOX
  const needsL1Deploy = isSandbox ? !l1PortalAddress : !l1FactoryAddress
  if (options.deployL1 && needsL1Deploy) {
    console.log(
      `\n📦 Step F0: Deploying ${
        isSandbox ? "local L1 bridge stack" : "StealthDepositFactory"
      } (${network})...`,
    )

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
      const normalizedL1PrivateKey = (
        l1PrivateKey.startsWith("0x") ? l1PrivateKey : `0x${l1PrivateKey}`
      ) as `0x${string}`

      const relayerAccount = privateKeyToAccount(normalizedL1PrivateKey)
      const l1Public = createPublicClient({ chain: l1Chain, transport: http(l1RpcUrl) })
      const l1Wallet = createWalletClient({
        account: relayerAccount,
        chain: l1Chain,
        transport: http(l1RpcUrl),
      })

      if (isSandbox) {
        const { deployBridgeContractsWithRealNitro, mintTestTokens } = await import(
          "@obsidion/l1-bridge"
        )
        const { LocalTEESignerClient } = await import("../bridge-relayer/src/tee/index.js")
        const { EthAddress: TeeEthAddress } = await import("@aztec/foundation/eth-address")

        const nodeInfo = await node.getNodeInfo()
        const l1Addrs = nodeInfo.l1ContractAddresses
        const draftBridgeContext = {
          l1Portal: TeeEthAddress.ZERO,
          l1ChainId: BigInt(l1ChainId),
          l2Bridge: AztecAddress.ZERO,
          rollupVersion: BigInt(nodeInfo.rollupVersion),
        }
        sandboxTeeSigner = await LocalTEESignerClient.fromEnv(draftBridgeContext)
        console.log(`   ✅ TEE signer loaded: ${sandboxTeeSigner.ethAddress.toString()}`)

        const l1Block = await l1Public.getBlock()
        const l1Deployment = await deployBridgeContractsWithRealNitro(
          l1Wallet as any,
          l1Public as any,
          {
            registry: l1Addrs.registryAddress.toString() as `0x${string}`,
            rollup: l1Addrs.rollupAddress.toString() as `0x${string}`,
            inbox: l1Addrs.inboxAddress.toString() as `0x${string}`,
            outbox: l1Addrs.outboxAddress.toString() as `0x${string}`,
            rollupVersion: BigInt(nodeInfo.rollupVersion),
          },
          {
            pubKeyX: sandboxTeeSigner.publicKey.x,
            pubKeyY: sandboxTeeSigner.publicKey.y,
            ethAddress: sandboxTeeSigner.ethAddress,
            encryptionPublicKey: sandboxTeeSigner.encryptionPublicKey,
          },
          {
            relayerPrivateKey: normalizedL1PrivateKey,
            l1Chain,
            l1RpcUrl,
            l1ChainTimestampMillis: Number(l1Block.timestamp) * 1000,
          },
        )
        sandboxNitroDeployment = l1Deployment

        l1PortalAddress = l1Deployment.tokenPortal
        l1TokenAddress = l1Deployment.testToken
        l1FactoryAddress = l1Deployment.stealthDepositFactory

        console.log(`   ✅ TokenPortal: ${l1PortalAddress}`)
        console.log(`   ✅ MockERC20:   ${l1TokenAddress}`)
        console.log(`   ✅ Factory:     ${l1FactoryAddress}`)

        saveL1Addresses(
          network,
          {
            token: l1TokenAddress!,
            portal: l1PortalAddress,
            factory: l1FactoryAddress!,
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
        const mintAmount = 10000n * 10n ** 6n // 10,000 USDC-decimals test tokens

        const ethTxHash = await l1Wallet.sendTransaction({
          to: depositor,
          value: 10n * 10n ** 18n, // 10 ETH
          chain: l1Chain,
        })
        await l1Public.waitForTransactionReceipt({ hash: ethTxHash })
        console.log(`   ✅ Sent 10 ETH to depositor ${depositor}`)

        await mintTestTokens(
          l1Wallet as any,
          l1Public as any,
          l1TokenAddress! as `0x${string}`,
          depositor,
          mintAmount,
        )
        console.log(`   ✅ Minted 10,000 test tokens to depositor ${depositor}`)
      } else {
        const { deployStealthDepositFactory } = await import("@obsidion/l1-bridge")

        l1FactoryAddress = await deployStealthDepositFactory(l1Wallet as any, l1Public as any)
        console.log(`   ✅ Factory: ${l1FactoryAddress}`)

        // Save the factory; oxide-owned token/portal slots are preserved untouched.
        saveL1Addresses(network, { factory: l1FactoryAddress! }, options.registryPath)
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      console.error(`   ❌ L1 deployment failed: ${errorMsg}`)
      errors.push({ contractName: "l1-bridge" as any, error: errorMsg })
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

  if (shouldDeployTokens) {
    console.log(`\n📦 Step F: Deploying the consolidated bridge/token (assertedToken)...`)

    try {
      // Build send options with fee payment (uses bootstrap FPC if our FPC isn't deployed)
      const tokenSendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod)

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
      // the same consolidated assertedToken contract ("USDC" survives only as
      // its display symbol). The bridge deploy above IS the token deploy.
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      console.error(`   ❌ Failed to deploy bridge/tokens: ${errorMsg}`)
      errors.push({ contractName: "tokens", error: errorMsg })
    }
  } else if (options.tokenAddresses) {
    // Use a pre-deployed token address (consolidated assertedToken contract)
    console.log("\n📦 Step F: Registering pre-deployed tokens...")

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
  }

  // ─────────────────────────────────────────────────────────────
  // F2. Initialize L1 portal → L2 bridge link (SANDBOX ONLY)
  // ─────────────────────────────────────────────────────────────
  // On testnet+ the TEEPortal is oxide-deployed and oxide-initialized — its
  // binding arrives ready via the env-registry manifest, so there is nothing
  // to initialize. Locally, the portal deployed in F0 must be linked to the
  // bridge deployed in Step F.

  if (network === Network.SANDBOX) {
    // Resolve bridge address from the local JSON file (saveDeploymentProgress writes here,
    // but ContractService's in-memory map may not have the freshly deployed address yet)
    let l2BridgeAddress: string | undefined
    try {
      const regPath = options.registryPath || DEFAULT_REGISTRY_PATH
      const regData = JSON.parse(readFileSync(regPath, "utf8"))
      l2BridgeAddress = regData[options.version]?.assertedToken?.address?.[network]
    } catch {}

    if (!l1PortalAddress || !l2BridgeAddress || !l1TokenAddress) {
      console.log(
        `\n📦 Step F2: Skipping portal init (portal=${!!l1PortalAddress}, bridge=${!!l2BridgeAddress}, token=${!!l1TokenAddress})`,
      )
    } else {
      try {
        const { createPublicClient, createWalletClient, http } = await import("viem")
        const { privateKeyToAccount } = await import("viem/accounts")
        const { foundry } = await import("viem/chains")
        const { initializePortal } = await import("@obsidion/l1-bridge")
        const { createExtendedL1Client } = await import("@aztec/ethereum/client")
        const {
          LocalTEESignerClient,
          assertTeeSignerApproved,
          registerTeeSigner,
        } = await import("../bridge-relayer/src/tee/index.js")
        const { EthAddress: TeeEthAddress } = await import("@aztec/foundation/eth-address")

        const _l1Key = (process.env.L1_PRIVATE_KEY_SANDBOX ??
          process.env.L1_PRIVATE_KEY) as `0x${string}`

        if (_l1Key) {
          const normalizedL1Key = (
            _l1Key.startsWith("0x") ? _l1Key : `0x${_l1Key}`
          ) as `0x${string}`
          const relayerAccount = privateKeyToAccount(normalizedL1Key)
          const l1Public = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
          const l1Wallet = createWalletClient({
            account: relayerAccount,
            chain: foundry,
            transport: http(l1RpcUrl),
          })
          let portalLinked = false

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
            // TEEPortal's `initialize` is one-shot — once bound to an L2 bridge,
            // the binding cannot be moved. If the L2 bridge has been redeployed
            // we must redeploy the portal too. Surface this loudly so an
            // operator can react.
            const desiredBridge = AztecAddress.fromString(l2BridgeAddress).toString().toLowerCase()
            const portalBridge = (
              (await l1Public.readContract({
                address: l1PortalAddress as `0x${string}`,
                abi: [
                  {
                    name: "$l2Bridge",
                    type: "function",
                    inputs: [],
                    outputs: [{ type: "bytes32" }],
                    stateMutability: "view",
                  },
                ],
                functionName: "$l2Bridge",
              })) as `0x${string}`
            ).toLowerCase()

            if (portalBridge === desiredBridge) {
              console.log(
                `\n📦 Step F2: L1 portal already linked to current L2 bridge (${desiredBridge.slice(
                  0,
                  10,
                )}...), skipping`,
              )
              portalLinked = true
            } else {
              console.error(
                `\n📦 Step F2: L1 portal linked to STALE L2 bridge\n` +
                  `   stored:  ${portalBridge}\n` +
                  `   desired: ${desiredBridge}\n` +
                  `   ⚠️ TEEPortal binding is immutable — redeploy the portal to bind to the new bridge.`,
              )
              // TEEPortal has no migrate surface — exit cleanly so the
              // operator can decide whether to redeploy.
              throw new Error(
                `TEEPortal at ${l1PortalAddress} is bound to a stale L2 bridge (${portalBridge}); redeploy the portal to bind to ${desiredBridge}.`,
              )
            }
          } else {
            console.log(`\n📦 Step F2: Initializing L1 portal → L2 bridge link...`)

            await initializePortal(
              l1Wallet as any,
              l1Public as any,
              l1PortalAddress as `0x${string}`,
              AztecAddress.fromString(l2BridgeAddress),
            )
            console.log(
              `   ✅ L1 portal initialized (linked to L2 bridge ${l2BridgeAddress.slice(
                0,
                10,
              )}...)`,
            )
            portalLinked = true
          }

          if (portalLinked) {
            const nodeInfo = await node.getNodeInfo()
            const bridgeAddress = AztecAddress.fromString(l2BridgeAddress)
            const bridgeContext = {
              l1Portal: TeeEthAddress.fromString(l1PortalAddress),
              l1ChainId: BigInt(l1ChainId),
              l2Bridge: bridgeAddress,
              rollupVersion: BigInt(nodeInfo.rollupVersion),
            }
            const reifiedSigner = (
              sandboxTeeSigner ?? (await LocalTEESignerClient.fromEnv(bridgeContext))
            ).withBridgeContext(bridgeContext)

            if (sandboxNitroDeployment) {
              console.log("\n📦 Step F3: Registering sandbox TEE signer on L1 + L2...")

              const bridgeArtifact = await contractService.getArtifactForContract(
                DEFAULT_CONTRACTS.assertedToken,
              )
              const ownFpcAddress = wallet.getOwnSponsorFPCAddress()
              const teeFeePaymentMethod =
                feePaymentMethod ??
                (ownFpcAddress
                  ? new ObsidionFeeJuicePaymentMethod(
                      ownFpcAddress,
                      GasSettings.fallback({
                        maxFeesPerGas: await wallet.node.getCurrentMinFees(),
                      }),
                    )
                  : undefined)

              await registerTeeSigner({
                signer: reifiedSigner,
                portal: sandboxNitroDeployment.portal,
                fixture: sandboxNitroDeployment.fixture,
                nitroValidatorAddress: sandboxNitroDeployment.nitroValidatorAddress,
                l2BridgeAddress: bridgeAddress,
                bridgeArtifact,
                wallet,
                relayerAccount: adminAccount as any,
                l1Client: createExtendedL1Client([l1RpcUrl], normalizedL1Key, foundry),
                network: Network.SANDBOX,
                feePaymentMethod: teeFeePaymentMethod,
              })
              console.log(`   ✅ Sandbox TEE signer registered: ${reifiedSigner.ethAddress}`)
            } else {
              console.log("\n📦 Step F3: Verifying existing sandbox TEE signer approval...")
            }

            await assertTeeSignerApproved({
              node,
              l2BridgeAddress: bridgeAddress,
              signer: reifiedSigner,
            })
          }
        } else {
          throw new Error(
            "L1_PRIVATE_KEY_SANDBOX or L1_PRIVATE_KEY is required to initialize the " +
              "sandbox portal and register the TEE signer.",
          )
        }
      } catch (initErr) {
        const errorMsg = initErr instanceof Error ? initErr.message : String(initErr)
        console.error(`   ❌ Portal initialization / TEE registration failed:`, errorMsg)
        errors.push({ contractName: "teeSignerRegistration", error: errorMsg })
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // G. Paylink contracts: refresh VKEY_HASH (if paylink_email),
  //    compile selected paylinks, regenerate the @obsidion/core
  //    auto-gen snapshot. The snapshot regen runs even when
  //    only a subset is recompiled — refreshPaylinkClassIdSnapshot
  //    preserves prior values for paylinks not in this set.
  // ─────────────────────────────────────────────────────────────

  // Paylink TOKEN_ADDRESS source: the consolidated assertedToken contract
  // (the variable keeps its historical name; "USDC" is its display symbol).
  const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.assertedToken)

  // Respect includes/excludes for paylink contracts (camelCase names in DEFAULT_CONTRACTS)
  const contractDirs: string[] = ["paylink_email", "paylink_direct"].filter((dir) => {
    const contractName = dir.replace(/_([a-z])/g, (_, c: string) =>
      c.toUpperCase(),
    ) as DeployableContract
    return shouldDeploy(contractName, options)
  })

  const shouldBuildPaylink = contractDirs.length > 0 && (oidcKeyRegistryAddress || usdcAddress)

  if (shouldBuildPaylink) {
    console.log("\n📦 Step G: Paylink compile + class id snapshot refresh...")
    try {
      // Refresh the ZKJWT_VKEY_HASH constant + committed vk whenever the email
      // paylink is in scope. ULT-79: the hash is no longer baked into
      // paylink_email bytecode, so this no longer gates the compile for class-id
      // reasons — but the email deposit still sources its vkey_hash from this
      // constant, so it must stay fresh.
      if (contractDirs.includes("paylink_email")) {
        await refreshZkJwtVkeyHash()
      }

      const { classIds } = await patchAndCompilePaylinks(usdcAddress?.toString(), contractDirs)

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

  // ─────────────────────────────────────────────────────────────
  // Post-deploy: auto-refresh paylink class ids when the token
  // (assertedToken) was redeployed. TOKEN_ADDRESS in paylink_note lib is the
  // only address that bakes into paylink bytecode, so it is the only redeploy
  // that changes the class ids. (ULT-79: the OIDC key registry address moved
  // to a runtime per-deposit arg, so a registry redeploy no longer changes any
  // class id and is NOT a trigger.) Skipping this leaves @obsidion/core
  // constants out of sync and breaks the mobile/email-registry assertions.
  // ─────────────────────────────────────────────────────────────
  const triggerNames = [DEFAULT_CONTRACTS.assertedToken] as string[]
  const trigger = results.some((r) => !r.skipped && triggerNames.includes(r.contractName as string))
  if (trigger && !options.allowStalePaylinkClassIds) {
    console.log("\n🔁 Auto-refresh: token was redeployed; refreshing paylink class ids...")
    await refreshZkJwtVkeyHash()
    const allPaylinks = ["paylink_email", "paylink_direct", "paylink_twitter", "paylink_zkp_name"]
    await patchAndCompilePaylinks(usdcAddress?.toString(), allPaylinks)
    await refreshPaylinkClassIdSnapshot()
    console.log("   ✅ Paylink class ids refreshed in @obsidion/core/constants")
  } else if (trigger && options.allowStalePaylinkClassIds) {
    console.log(
      "\n⚠️  Token redeployed but --allowStalePaylinkClassIds set; skipping refresh.",
    )
    console.log(
      "   @obsidion/core/constants is now stale — assertions in mobile + email-registry will fail.",
    )
  }

  return {
    network,
    version,
    adminAccount: adminAddress.toString(),
    results,
    errors,
  }
}
