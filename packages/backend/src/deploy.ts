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
 *   await deployContracts({ network: "sandbox", version: "0.6.0" })
 */

import { readFileSync, writeFileSync, existsSync } from "fs"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { Account, AccountWithSecretKey } from "@aztec/aztec.js/account"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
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
  EmailRegistryService,
  IdentityRegistryService,
  TokenService,
  TokenBridgeService,
  WebauthnModuleContract,
  DevModuleContract,
  ObsidionAccountContract,
  // MpkJwtRecoveryModuleService,
  // AutoShielderService,
  ContractName,
  ObsidionFeeJuicePaymentMethod,
} from "@obsidion/sdk"
import { FPCDeployer } from "../fees/src/FPCDeployer.js"
import { FeeJuiceBridgeHandler } from "../fees/src/FeeJuiceBridgeHandler.js"
import { ObsidionWalletBackend } from "./ObsidionWalletBackend.js"
import { FPCManager } from "../fees/src/FPCManager.js"
import { ObsidionSigner } from "../fees/src/ObsidionFPC/ObsidionSigner.js"
import {
  DeployOptions,
  DeployableContract,
  NetworkType,
  ContractInfoByVersion,
  DeploymentResult,
  DeploymentSummary,
} from "./deploy.types.js"
import dotenv from "dotenv"
dotenv.config()

// ─────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────

const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/artifacts"
const DEFAULT_REGISTRY_PATH = "./address-registry/deployed-contracts.json"

/**
 * Network-specific default configurations
 */
const NETWORK_DEFAULTS = {
  sandbox: {
    nodeUrl: "http://localhost:8080",
    l1RpcUrl: "http://localhost:8545",
    l1ChainId: 31337,
  },
  testnet: {
    nodeUrl: "https://rpc.testnet.aztec-labs.com",
    l1RpcUrl: "https://eth-sepolia.g.alchemy.com/v2/k41VVkjEmsaCzjgz37tyI",
    l1ChainId: 11155111, // Sepolia
  },
  mainnet: {
    nodeUrl: "", // TBD
    l1RpcUrl: "", // TBD
    l1ChainId: 1,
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

  // Write immediately
  writeFileSync(registryPath, JSON.stringify(registry, null, 2))
  console.log(`   📝 Saved ${contractName} to registry`)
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
        const gasSettings = GasSettings.default({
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
  const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(
    options.sponsoredFpcAddress,
  )

  return paymentMethod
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
        gasSettings: GasSettings.default({
          maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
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
        gasSettings: GasSettings.default({
          maxFeesPerGas: await wallet.node.getCurrentMinFees(),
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

/**
 * Upload artifact to registry server
 */
async function uploadArtifact(artifact: ContractArtifact): Promise<void> {
  const response = await fetch(ARTIFACT_REGISTRY_URL, {
    method: "POST",
    body: JSON.stringify(artifact),
    headers: { "Content-Type": "application/json" },
  })

  if (!response.ok) {
    throw new Error(
      `Failed to upload artifact ${artifact.name}: ${response.status} ${response.statusText}`,
    )
  }

  console.log(`   Uploaded artifact: ${artifact.name}`)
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
 * await deployContracts({ network: "sandbox", version: "0.6.0" })
 *
 * @example
 * // Partial testnet deployment (email registry only)
 * await deployContracts({
 *   network: "testnet",
 *   version: "0.6.0",
 *   includes: ["emailRegistry"],
 *   adminSecretKey: Fr.fromString("0x..."),
 * })
 */
export async function deployContracts(options: DeployOptions): Promise<DeploymentSummary> {
  const { network, version } = options

  // Get network-specific defaults
  const networkDefaults = NETWORK_DEFAULTS[network]

  const nodeUrl = options.nodeUrl ?? networkDefaults.nodeUrl
  const l1RpcUrl = options.l1RpcUrl ?? networkDefaults.l1RpcUrl
  const l1ChainId = options.l1ChainId ?? networkDefaults.l1ChainId
  const registryPath = options.registryPath ?? DEFAULT_REGISTRY_PATH
  const timeout = options.timeout ?? (network === "sandbox" ? undefined : TESTNET_TIMEOUT)

  // Network-specific env vars for email configuration
  const googleClientId =
    options.googleClientId ??
    (network === "sandbox"
      ? process.env.GOOGLE_CLIENT_ID_SANDBOX
      : process.env.GOOGLE_CLIENT_ID_TESTNET) ??
    process.env.GOOGLE_CLIENT_ID

  const backendUrl =
    options.backendUrl ??
    (network === "sandbox" ? process.env.BACKEND_URL_SANDBOX : process.env.BACKEND_URL_TESTNET) ??
    process.env.BACKEND_URL ??
    "https://registry.obsidion.xyz/email"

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
  const proverEnabled = network !== "sandbox"
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })
  console.log(`   Connected to Aztec node (prover: ${proverEnabled ? "enabled" : "disabled"})`)

  // Create ContractService with in-memory storage
  const storage = new NodeContractServiceStorage(version, network)
  const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, network, {
    useHardcodedArtifact,
    useLocalArtifactForToken,
  })

  // Load existing addresses from registry
  await loadRegistryIntoContractService(contractService, registryPath, version, network)

  // Create FPC deployer early
  const fpcDeployer = new FPCDeployer(wallet, contractService)

  // ─────────────────────────────────────────────────────────────
  // B. Artifact Upload (Optional Early Exit)
  // ─────────────────────────────────────────────────────────────

  if (options.artifactMode === "upload" || options.artifactMode === "uploadOnly") {
    console.log("\n📤 Step B: Uploading artifacts...")

    const artifactsToUpload = [
      {
        name: DEFAULT_CONTRACTS.webauthnModule,
        include: shouldDeploy(DEFAULT_CONTRACTS.webauthnModule, options),
      },
      {
        name: DEFAULT_CONTRACTS.devModule,
        include: shouldDeploy(DEFAULT_CONTRACTS.devModule, options),
      },
      {
        name: DEFAULT_CONTRACTS.emailRegistry,
        include: shouldDeploy(DEFAULT_CONTRACTS.emailRegistry, options),
      },
      {
        name: DEFAULT_CONTRACTS.identityRegistry,
        include: shouldDeploy(DEFAULT_CONTRACTS.identityRegistry, options),
      },
      {
        name: DEFAULT_CONTRACTS.obsidionAccount,
        include: shouldDeploy(DEFAULT_CONTRACTS.obsidionAccount, options),
      },
      { name: DEFAULT_CONTRACTS.sponsorFPC, include: shouldDeploy("sponsorFPC", options) },
      { name: DEFAULT_CONTRACTS.obsidionFPC, include: shouldDeploy(DEFAULT_CONTRACTS.obsidionFPC, options) },
    ]

    for (const { name, include } of artifactsToUpload) {
      if (include) {
        try {
          const artifact = await contractService.getArtifactForContract(name as ContractName)
          await uploadArtifact(artifact)
        } catch (error) {
          console.warn(`   Failed to upload ${name}: ${error}`)
        }
      }
    }

    // Upload token artifacts if deploying tokens
    // if (options.deployLocalTokens || options.tokenAddresses) {
    //   try {
    //     const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    //     await uploadArtifact(tokenArtifact)
    //     const dripperArtifact = await contractService.getArtifactForContract(
    //       DEFAULT_CONTRACTS.tokenDripper,
    //     )
    //     await uploadArtifact(dripperArtifact)
    //   } catch (error) {
    //     console.warn(`   Failed to upload token artifacts: ${error}`)
    //   }
    // }

    console.log("   All artifacts uploaded successfully")

    if (options.artifactMode === "uploadOnly") {
      console.log("\n✅ artifactMode=uploadOnly, skipping deployment")
      return {
        network,
        version,
        adminAccount: "",
        results,
        errors,
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // C. Admin Account Setup
  // ─────────────────────────────────────────────────────────────

  console.log("\n👤 Step C: Setting up admin account...")

  // Setup fee payment first (needed for admin deployment on testnet)
  let feePaymentMethod = await setupFeePaymentMethod(wallet, fpcDeployer, contractService, options)

  let adminAccount: Account
  const adminSalt = options.adminSalt ?? Fr.ONE

  if (options.adminSecretKey) {
    // Use existing admin account
    console.log("   Loading existing admin account...")
    adminAccount = await wallet.getAdminAccount(options.adminSecretKey, adminSalt)
  } else {
    // Create new admin account
    const adminSecretKey = process.env.ADMIN_SECRET_KEY
      ? Fr.fromString(process.env.ADMIN_SECRET_KEY)
      : Fr.random()

    console.log("   Creating new admin account...")
    const { account } = await wallet.createAdminAccount(
      adminSecretKey,
      adminSalt,
      options.adminSigningKey,
      feePaymentMethod,
    )
    adminAccount = account

    if (!process.env.ADMIN_SECRET_KEY) {
      console.log(`   ⚠️  New admin secret key generated: ${adminSecretKey.toString()}`)
      console.log(`   ⚠️  Save this key to ADMIN_SECRET_KEY env var for future deployments!`)
    }
  }

  const adminAddress = adminAccount.getAddress()
  console.log(`   Admin account: ${adminAddress.toString()}`)

  // Save admin account to registry
  const adminArtifactHash = (await computeArtifactHash(SchnorrAccountContractArtifact)).toString()
  saveDeploymentProgress("adminAccount", adminAddress.toString(), adminArtifactHash, options)

  // Shared L1/FPC infrastructure (used by Step D and D2)
  let l1Client = options.l1Clients
  let bridgeHandler: FeeJuiceBridgeHandler | undefined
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
        // Validate L1 config for non-sandbox (need either l1Clients, l1Mnemonic, or L1_PRIVATE_KEY)
        const l1PrivateKey = process.env.L1_PRIVATE_KEY
        if (network !== "sandbox" && !options.l1Clients && !options.l1Mnemonic && !l1PrivateKey) {
          throw new Error(
            "L1 configuration (l1Clients, l1Mnemonic, or L1_PRIVATE_KEY env) required for testnet/mainnet",
          )
        }

        // Create or use existing L1 client
        if (!l1Client) {
          // For sandbox, always use test mnemonic (pre-funded Anvil accounts)
          // For testnet/mainnet, prefer L1_PRIVATE_KEY
          const useL1PrivateKey = network !== "sandbox" && l1PrivateKey

          if (useL1PrivateKey) {
            // Use L1_PRIVATE_KEY env var (testnet/mainnet only)
            const key = l1PrivateKey.startsWith("0x") ? l1PrivateKey : `0x${l1PrivateKey}`
            l1Client = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
              key as `0x${string}`,
              l1RpcUrl,
              l1ChainId,
            )
          } else {
            // Use mnemonic (default for sandbox, fallback for others)
            l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
              options.l1Mnemonic || "test test test test test test test test test test test junk",
              options.l1HdIndex || 0,
              l1RpcUrl,
              l1ChainId,
            )
          }
        }

        bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId)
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
          bridgeTimeoutSeconds: network === "sandbox" ? 120 : 600,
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
    const operatorKeyHex = options.operatorPrivateKey ?? process.env.OBSIDION_FPC_OPERATOR_KEY

    if (!operatorKeyHex) {
      console.log(
        "\n📦 Step D2: Skipping ObsidionFPC — no operator key provided " +
          "(set --operatorPrivateKey or OBSIDION_FPC_OPERATOR_KEY env var)",
      )
    } else {
      const existingObsidionFPC = await contractService.getContractAddress(
        DEFAULT_CONTRACTS.obsidionFPC,
      )

      let obsidionFpcExistsOnChain = false
      if (existingObsidionFPC) {
        try {
          const instance = await node.getContract(existingObsidionFPC)
          obsidionFpcExistsOnChain = instance !== undefined
        } catch {
          obsidionFpcExistsOnChain = false
        }
      }

      if (existingObsidionFPC && obsidionFpcExistsOnChain && !options.forceRedeploy) {
        console.log(
          `\n📦 Step D2: ObsidionFPC already exists at ${existingObsidionFPC}, skipping...`,
        )
        results.push({
          contractName: DEFAULT_CONTRACTS.obsidionFPC,
          address: existingObsidionFPC.toString(),
          artifactHash: "",
          skipped: true,
          reason: "Already deployed",
        })
      } else {
        if (existingObsidionFPC && !obsidionFpcExistsOnChain) {
          console.log(
            `\n📦 Step D2: ObsidionFPC in registry (${existingObsidionFPC}) not found on-chain`,
          )
          console.log(`   📝 Sandbox was likely restarted. Deploying fresh ObsidionFPC...`)
        } else {
          console.log("\n📦 Step D2: Deploying ObsidionFPC...")
        }

        try {
          const operatorKeyBytes = Buffer.from(operatorKeyHex.replace(/^0x/, ""), "hex")
          if (operatorKeyBytes.length !== 32) {
            throw new Error(
              `Operator private key must be 32 bytes, got ${operatorKeyBytes.length}`,
            )
          }
          const operatorSigner = new ObsidionSigner(operatorKeyBytes)
          const { x: operatorPubkeyX, y: operatorPubkeyY } =
            await operatorSigner.getPublicKeyFr()

          const certChainVkeyHash = options.certChainVkeyHash ?? Fr.ZERO

          // Ensure L1 infrastructure is available (create if Step D was skipped)
          if (!l1Client) {
            const l1PrivateKey = process.env.L1_PRIVATE_KEY
            if (network !== "sandbox" && !options.l1Mnemonic && !l1PrivateKey) {
              throw new Error(
                "L1 configuration (l1Mnemonic or L1_PRIVATE_KEY env) required for ObsidionFPC funding",
              )
            }
            const useL1PrivateKey = network !== "sandbox" && l1PrivateKey
            if (useL1PrivateKey) {
              const key = l1PrivateKey!.startsWith("0x")
                ? l1PrivateKey!
                : `0x${l1PrivateKey!}`
              l1Client = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
                key as `0x${string}`,
                l1RpcUrl,
                l1ChainId,
              )
            } else {
              l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
                options.l1Mnemonic ||
                  "test test test test test test test test test test test junk",
                options.l1HdIndex || 0,
                l1RpcUrl,
                l1ChainId,
              )
            }
          }
          if (!bridgeHandler) {
            bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId)
          }
          if (!fpcManager) {
            fpcManager = new FPCManager(
              wallet,
              fpcDeployer,
              bridgeHandler,
              adminAccount,
              contractService,
            )
          }

          const obsidionFPC = await fpcManager.deployAndFundObsidionFPC(
            adminAddress,
            operatorPubkeyX,
            operatorPubkeyY,
            certChainVkeyHash,
            {
              network,
              existingSponsoredPaymentMethod: feePaymentMethod,
              bridgeTimeoutSeconds: network === "sandbox" ? 120 : 600,
            },
          )

          const obsidionFPCArtifact = await contractService.getArtifactForContract(
            DEFAULT_CONTRACTS.obsidionFPC,
          )
          const artifactHash = (await computeArtifactHash(obsidionFPCArtifact)).toString()

          saveDeploymentProgress(
            DEFAULT_CONTRACTS.obsidionFPC,
            obsidionFPC.address.toString(),
            artifactHash,
            options,
          )

          results.push({
            contractName: DEFAULT_CONTRACTS.obsidionFPC,
            address: obsidionFPC.address.toString(),
            artifactHash,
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

  // // WebAuthn Module — disabled, not compiled for rc.4
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.webauthnModule,
  //   async () => {
  //     const artifact = await contractService.getArtifactForContract(
  //       DEFAULT_CONTRACTS.webauthnModule,
  //     )
  //     const sendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod)
  //     const result = await WebauthnModuleContract.deploy(wallet, artifact).send(sendOptions)
  //     return { address: (result as any).receipt?.contract?.address ?? result.address }
  //   },
  //   () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.webauthnModule),
  // )

  // // Dev Module
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.devModule,
  //   async () => {
  //     const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.devModule)
  //     const sendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod)
  //     const result = await DevModuleContract.deploy(wallet, artifact)
  //       .send(sendOptions)
  //       .wait({ timeout })
  //     return { address: result.contract.address }
  //   },
  //   () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.devModule),
  // )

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

  // Email Registry
  let emailRegistryAddress: AztecAddress | null = null
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.emailRegistry,
  //   async () => {
  //     if (!googleClientId || !backendUrl) {
  //       throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set")
  //     }

  //     const networkId =
  //       (await (await wallet.node.getBlock(BlockNumber(1)))?.hash())?.toString() || ""
  //     const service = new EmailRegistryService(
  //       wallet,
  //       adminAccount,
  //       backendUrl,
  //       googleClientId,
  //       networkId,
  //     )
  //     const contract = await service.deployEmailRegistryAndInitialize()
  //     emailRegistryAddress = contract.address
  //     return { address: contract.address }
  //   },
  //   () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.emailRegistry),
  // )

  //// Get email registry address if not deployed but needed for sendToEmail
  // if (!emailRegistryAddress && shouldDeploy(DEFAULT_CONTRACTS.sendToEmail, options)) {
  //   const storedAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.emailRegistry)
  //   emailRegistryAddress = storedAddress ?? null
  // }

  // // SendToEmail (needs email registry address)
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.sendToEmail,
  //   async () => {
  //     if (!emailRegistryAddress) {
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
  //       emailRegistryAddress,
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

  // Obsidion Account (class registration only)
  await deployIfNeeded(
    DEFAULT_CONTRACTS.obsidionAccount,
    async () => {
      const artifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionAccount,
      )
      const deployOptions = await createDeployOptions(wallet, adminAddress, feePaymentMethod, {
        skipClassPublication: false,
      })
      const { contract } = await ObsidionAccountContract.deploy(wallet, artifact).send(
        deployOptions,
      )
      return { address: contract.address }
    },
    () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount),
  )

  // // MpkJwt Recovery Module (requires email registry)
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.mpkJwtRecoveryModule,
  //   async () => {
  //     // Get email registry address - required for recovery module
  //     let emailRegAddr: AztecAddress | undefined = emailRegistryAddress ?? undefined
  //     if (!emailRegAddr) {
  //       emailRegAddr = await contractService.getContractAddress(DEFAULT_CONTRACTS.emailRegistry)
  //     }
  //     if (!emailRegAddr) {
  //       throw new Error("Email registry address required for mpkJwtRecoveryModule")
  //     }

  //     // Recovery module parameters
  //     const minimumDelay = 60n * 60n * 24n // 1 day in seconds
  //     const maximumDelay = 60n * 60n * 24n * 30n // 30 days in seconds
  //     const minimumExpiry = 60n * 60n * 24n * 7n // 7 days in seconds
  //     const maximumExpiry = 60n * 60n * 24n * 365n // 365 days in seconds

  //     const service = new MpkJwtRecoveryModuleService(wallet, adminAccount)
  //     const sendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod)
  //     const contract = await service.deployModule(
  //       adminAddress,
  //       emailRegAddr,
  //       minimumDelay,
  //       maximumDelay,
  //       minimumExpiry,
  //       maximumExpiry,
  //       sendOptions,
  //     )
  //     return { address: contract.address }
  //   },
  //   () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.mpkJwtRecoveryModule),
  // )

  // // AutoShielder Module
  // await deployIfNeeded(
  //   DEFAULT_CONTRACTS.autoShielder,
  //   async () => {
  //     const service = new AutoShielderService(wallet, adminAccount)
  //     const sendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod)
  //     const contract = await service.deployModule(sendOptions)
  //     return { address: contract.address }
  //   },
  //   () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.autoShielder),
  // )

  // ─────────────────────────────────────────────────────────────
  // F. Token Deployments
  // ─────────────────────────────────────────────────────────────

  if (options.deployLocalTokens) {
    console.log("\n📦 Step F: Deploying bridge + USDC token...")

    try {
      // Build send options with fee payment (uses bootstrap FPC if our FPC isn't deployed)
      const tokenSendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod)

      // Deploy token bridge (minter for USDC)
      const usdcService = await TokenService.create(wallet, adminAccount, "USDC")
      const bridgeService = await TokenBridgeService.create(wallet, adminAccount, usdcService)
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionTokenBridge,
      )

      const storedBridge = await contractService.getContractAddress(
        DEFAULT_CONTRACTS.obsidionTokenBridge,
      )
      let bridgeAddress: AztecAddress | undefined
      if (!storedBridge || options.forceRedeploy) {
        const { EthAddress } = await import("@aztec/aztec.js/addresses")
        const portalEthAddress = options.portalAddress
          ? EthAddress.fromString(options.portalAddress)
          : EthAddress.ZERO
        const bridgeL1ChainId = options.portalAddress
          ? BigInt(l1ChainId)
          : 0n
        const bridge = await bridgeService.deployBridge(
          adminAccount.getAddress(),
          portalEthAddress,
          bridgeL1ChainId,
          { sendOptions: tokenSendOptions },
        )
        bridgeAddress = bridge.address
        const bridgeArtifactHash = (await computeArtifactHash(bridgeArtifact)).toString()
        saveDeploymentProgress(
          "obsidionTokenBridge",
          bridge.address.toString(),
          bridgeArtifactHash,
          options,
        )
        console.log(`   ✅ Token Bridge deployed at: ${bridge.address.toString()}`)
      } else {
        bridgeAddress = storedBridge
        console.log(`   Token Bridge already deployed at ${storedBridge}, skipping...`)
      }

      // Deploy USDC with bridge as minter
      const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
      const artifactHash = (await computeArtifactHash(tokenArtifact)).toString()

      const existingUsdc = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)
      if (!existingUsdc || options.forceRedeploy) {
        const deployed = await usdcService.deployToken("USDC", "USDC", 6, {
          minter: bridgeAddress ?? adminAccount.getAddress(),
          sendOptions: tokenSendOptions,
        })
        saveDeploymentProgress("USDC", deployed.address.toString(), artifactHash, options)
        console.log(`   ✅ USDC deployed at: ${deployed.address.toString()}`)

        // Set token on bridge so drip_to_private works
        if (bridgeAddress) {
          await bridgeService.setToken(deployed.address, { sendOptions: tokenSendOptions })
          console.log(`   ✅ Bridge token set to USDC`)
        }
      } else {
        console.log(`   USDC already deployed at ${existingUsdc}, skipping...`)
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      console.error(`   ❌ Failed to deploy bridge/tokens: ${errorMsg}`)
      errors.push({ contractName: "tokens", error: errorMsg })
    }
  } else if (options.tokenAddresses) {
    // Use pre-deployed token addresses
    console.log("\n📦 Step F: Registering pre-deployed tokens...")

    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const artifactHash = (await computeArtifactHash(tokenArtifact)).toString()

    if (options.tokenAddresses.USDC) {
      saveDeploymentProgress("USDC", options.tokenAddresses.USDC, artifactHash, options)
    }
    if (options.tokenAddresses.DAI) {
      saveDeploymentProgress("DAI", options.tokenAddresses.DAI, artifactHash, options)
    }
    if (options.tokenAddresses.WETH) {
      saveDeploymentProgress("WETH", options.tokenAddresses.WETH, artifactHash, options)
    }
    console.log("   ✅ Token addresses registered")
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

  return {
    network,
    version,
    adminAccount: adminAddress.toString(),
    results,
    errors,
  }
}
