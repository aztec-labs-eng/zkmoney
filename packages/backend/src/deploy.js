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
import { readFileSync, writeFileSync, existsSync } from "fs";
import { createAztecNodeClient } from "@aztec/aztec.js/node";
import { Fr } from "@aztec/aztec.js/fields";
import { GasSettings } from "@aztec/stdlib/gas";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { computeArtifactHash } from "@aztec/stdlib/contract";
import { BlockNumber } from "@aztec/foundation/branded-types";
import { SchnorrAccountContractArtifact } from "@aztec/accounts/schnorr";
import { ContractService, NodeContractServiceStorage, DEFAULT_CONTRACTS, TESTNET_TIMEOUT, PublicKeyRegistry, TokenService, TokenBridgeService, ObsidionAccountContract, ObsidionFeeJuicePaymentMethod, getAppAttestCertChainVkeyHash, Network, } from "@obsidion/sdk";
import { FPCDeployer } from "../fees/src/FPCDeployer.js";
import { FeeJuiceBridgeHandler } from "../fees/src/FeeJuiceBridgeHandler.js";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import { EmailRegistryServer } from "../email-registry/src/services/EmailRegistryServer.js";
import { FPCManager } from "../fees/src/FPCManager.js";
import { ObsidionSigner } from "../fees/src/ObsidionFPC/ObsidionSigner.js";
import dotenv from "dotenv";
dotenv.config();
// ─────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────
const DEFAULT_REGISTRY_PATH = "./address-registry/deployed-contracts.json";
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
};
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
function shouldDeploy(contractName, options) {
    // Excludes take precedence
    if (options.excludes?.includes(contractName)) {
        return false;
    }
    // If includes is specified, only deploy what's in the list
    if (options.includes && options.includes.length > 0) {
        return options.includes.includes(contractName);
    }
    // No includes specified = deploy all (minus excludes)
    return true;
}
/**
 * Load existing contract addresses from deployed-contracts.json into ContractService
 * This enables FPC reuse and idempotency checks
 */
async function loadRegistryIntoContractService(contractService, registryPath, version, network) {
    if (!existsSync(registryPath)) {
        console.log(`No registry file found at ${registryPath}, starting fresh`);
        return;
    }
    try {
        const content = readFileSync(registryPath, "utf8");
        const registry = JSON.parse(content);
        const versionData = registry[version];
        if (!versionData) {
            console.log(`No data for version ${version} in registry`);
            return;
        }
        let loadedCount = 0;
        for (const [contractName, contractInfo] of Object.entries(versionData)) {
            const address = contractInfo?.address?.[network];
            if (address) {
                try {
                    await contractService.setContractAddress(contractName, AztecAddress.fromString(address));
                    loadedCount++;
                }
                catch {
                    // Contract name might not be in DEFAULT_CONTRACTS, skip
                }
            }
        }
        console.log(`Loaded ${loadedCount} contract addresses from registry for ${network}/${version}`);
    }
    catch (error) {
        console.warn(`Error loading registry from ${registryPath}:`, error);
    }
}
/**
 * Save deployment progress to registry immediately after each deployment
 * This ensures crash recovery - if the script fails, we don't lose deployed contracts
 */
function saveDeploymentProgress(contractName, address, artifactHash, options) {
    const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH;
    // Read current registry
    let registry = {};
    try {
        if (existsSync(registryPath)) {
            registry = JSON.parse(readFileSync(registryPath, "utf8"));
        }
    }
    catch {
        console.warn(`Could not read existing registry, creating new one`);
    }
    // Ensure version exists
    if (!registry[options.version]) {
        registry[options.version] = {};
    }
    // Get existing entry or create new one
    const existingEntry = registry[options.version][contractName] || {
        address: { testnet: "", mainnet: "", sandbox: "" },
        artifactHash: "",
    };
    // Update the entry
    registry[options.version][contractName] = {
        ...existingEntry,
        address: {
            ...existingEntry.address,
            [options.network]: address,
        },
        artifactHash,
    };
    // Write immediately
    writeFileSync(registryPath, JSON.stringify(registry, null, 2));
    console.log(`   📝 Saved ${contractName} to registry`);
}
/**
 * Save L1 contract addresses (token, portal, factory, resolver) to the registry.
 * These are stored in a top-level `l1Addresses` section, keyed by network.
 */
function saveL1Addresses(network, addresses, registryPath = DEFAULT_REGISTRY_PATH) {
    let registry = {};
    try {
        if (existsSync(registryPath)) {
            registry = JSON.parse(readFileSync(registryPath, "utf8"));
        }
    }
    catch {
        console.warn(`Could not read existing registry, creating new one`);
    }
    const l1Addresses = registry.l1Addresses || {};
    l1Addresses[network] = addresses;
    registry.l1Addresses = l1Addresses;
    writeFileSync(registryPath, JSON.stringify(registry, null, 2));
    console.log(`   📝 Saved L1 addresses for ${network} to registry`);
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
async function setupFeePaymentMethod(wallet, fpcDeployer, contractService, options) {
    // 1. Try to use our existing FPC from the registry
    const existingOurFPC = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC);
    if (existingOurFPC) {
        console.log(`Using existing Sponsored FPC from registry: ${existingOurFPC}`);
        // Register it with PXE so it can be used
        try {
            const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC);
            const instance = await wallet.node.getContract(existingOurFPC);
            if (instance) {
                await wallet.pxe.registerContract({ instance, artifact });
                wallet.setOwnSponsorFPCAddress(existingOurFPC);
                // Use ObsidionFeeJuicePaymentMethod for our FPC (correct class!)
                const gasSettings = GasSettings.fallback({
                    maxFeesPerGas: await wallet.node.getCurrentMinFees(),
                });
                return new ObsidionFeeJuicePaymentMethod(existingOurFPC, gasSettings);
            }
        }
        catch (error) {
            console.warn(`Could not register existing FPC, will use Aztec's FPC for bootstrap`);
        }
    }
    // 2. Bootstrap: Use Aztec's existing Sponsored FPC
    // NOTE: Do NOT set wallet.setOwnSponsorFPCAddress here - that's only for our FPC
    console.log("No existing FPC found, using Aztec's Sponsored FPC for bootstrap...");
    try {
        const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(options.sponsoredFpcAddress);
        return paymentMethod;
    }
    catch (error) {
        if (options.network === Network.SANDBOX) {
            // Sandbox: SponsoredFPC might not be registered with PXE yet — register it manually
            console.log("Registering sandbox SponsoredFPC...");
            const { getSponsoredFPCInstance, getSponsoredFeePaymentMethod } = await import("@obsidion/sdk");
            const instance = await getSponsoredFPCInstance();
            const { SponsoredFPCContract } = await import("@aztec/noir-contracts.js/SponsoredFPC");
            await wallet.pxe.registerContract({ instance, artifact: SponsoredFPCContract.artifact });
            return await getSponsoredFeePaymentMethod(wallet.pxe);
        }
        throw error;
    }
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
async function createSendOptions(wallet, from, feePaymentMethod) {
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
        };
    }
    // Otherwise, use wallet's default (our FPC with ObsidionFeeJuicePaymentMethod)
    return wallet.getDefaultSendOptions(from);
}
/**
 * Create deploy options with fee payment method (for contract deployments)
 *
 * If no explicit feePaymentMethod is provided, uses wallet's default
 * (which uses our FPC with ObsidionFeeJuicePaymentMethod after it's deployed).
 */
async function createDeployOptions(wallet, from, feePaymentMethod, additionalOptions) {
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
        };
    }
    // Otherwise, use wallet's default and merge with additional options
    const defaultOptions = await wallet.getDefaultSendOptions(from);
    return {
        ...defaultOptions,
        ...additionalOptions,
    };
}
/**
 * Patch Noir sources with the given addresses, compile all paylink contracts,
 * and update class IDs in PaylinkService.ts + email-registry constants.
 *
 * This is the shared core used by both `--recompilePaylinks` (offline) and
 * the normal deploy flow (Steps G + Paylink Direct).
 *
 * @param usdcAddress - Token address to patch into paylink_note lib
 * @param emailRegistryAddr - Email registry address to patch into paylink_email (optional)
 * @param contractDirs - Which paylink contract dirs to compile (e.g. ["paylink_email", "paylink_direct"])
 */
async function patchAndCompilePaylinks(usdcAddress, emailRegistryAddr, contractDirs) {
    const { readFileSync: readFs, writeFileSync: writeFs } = await import("fs");
    const { resolve } = await import("path");
    const { execSync } = await import("child_process");
    const { loadContractArtifact } = await import("@aztec/stdlib/abi");
    const { getContractClassFromArtifact } = await import("@aztec/stdlib/contract");
    const { fileURLToPath } = await import("url");
    const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../");
    // 1. Patch TOKEN_ADDRESS in paylink_note lib (affects all paylink contracts)
    if (usdcAddress) {
        const libSrc = resolve(repoRoot, "packages/contracts/contracts/libs/paylink_note/src/lib.nr");
        let libSource = readFs(libSrc, "utf-8");
        const tokenPattern = /pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field\([0-9a-fA-Fx]+\);/;
        const tokenReplacement = `pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field(${usdcAddress});`;
        if (tokenPattern.test(libSource)) {
            libSource = libSource.replace(tokenPattern, tokenReplacement);
            writeFs(libSrc, libSource);
            console.log(`   Patched TOKEN_ADDRESS → ${usdcAddress}`);
        }
    }
    // 2. Patch EMAIL_REGISTRY_ADDRESS in paylink_email (if address available)
    if (emailRegistryAddr) {
        const emailSrc = resolve(repoRoot, "packages/contracts/contracts/paylink/paylink_email/src/main.nr");
        let emailSource = readFs(emailSrc, "utf-8");
        const emailPattern = /global EMAIL_REGISTRY_ADDRESS: AztecAddress = AztecAddress::from_field\([0-9a-fA-Fx]+\);/;
        const emailReplacement = `global EMAIL_REGISTRY_ADDRESS: AztecAddress = AztecAddress::from_field(${emailRegistryAddr});`;
        if (emailPattern.test(emailSource)) {
            emailSource = emailSource.replace(emailPattern, emailReplacement);
            writeFs(emailSrc, emailSource);
            console.log(`   Patched EMAIL_REGISTRY_ADDRESS → ${emailRegistryAddr}`);
        }
    }
    // 3. Compile contracts and collect class IDs
    const classIds = {};
    for (const contractDir of contractDirs) {
        console.log(`   Compiling ${contractDir}...`);
        execSync(`bash ${repoRoot}/scripts/build_contracts.sh -c ${contractDir}`, {
            cwd: repoRoot,
            stdio: "inherit",
        });
        const contractName = contractDir.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
        const pascalName = contractDir
            .split("_")
            .map((s) => s[0].toUpperCase() + s.slice(1))
            .join("");
        const artifactJsonPath = resolve(repoRoot, `packages/contracts/src/artifacts/target/${contractDir}/${contractDir}-${pascalName}.json`);
        const artifact = loadContractArtifact(JSON.parse(readFs(artifactJsonPath, "utf-8")));
        const contractClass = await getContractClassFromArtifact(artifact);
        const classId = contractClass.id.toString();
        classIds[contractName] = classId;
        console.log(`   ${contractDir} class ID: ${classId}`);
    }
    // 4. Update EXPECTED_PAYLINK_CLASS_IDS in PaylinkService.ts
    const paylinkServicePath = resolve(repoRoot, "packages/sdk/src/services/PaylinkService.ts");
    let paylinkSource = readFs(paylinkServicePath, "utf-8");
    for (const [contractName, classId] of Object.entries(classIds)) {
        const pattern = new RegExp(`${contractName}: "[0-9a-fA-Fx]*"`);
        if (pattern.test(paylinkSource)) {
            paylinkSource = paylinkSource.replace(pattern, `${contractName}: "${classId}"`);
            console.log(`   Updated PaylinkService ${contractName} → ${classId}`);
        }
    }
    writeFs(paylinkServicePath, paylinkSource);
    // 5. Update EXPECTED_ESCROW_CLASS_ID in email-registry constants (paylinkEmail class ID)
    if (classIds.paylinkEmail) {
        const emailRegistryConstantsPath = resolve(repoRoot, "packages/backend/email-registry/src/utils/constants.ts");
        let emailConstants = readFs(emailRegistryConstantsPath, "utf-8");
        const escrowPattern = /EXPECTED_ESCROW_CLASS_ID\s*=\s*\n?\s*"0x[0-9a-fA-F]+"/;
        if (escrowPattern.test(emailConstants)) {
            emailConstants = emailConstants.replace(escrowPattern, `EXPECTED_ESCROW_CLASS_ID =\n  "${classIds.paylinkEmail}"`);
            writeFs(emailRegistryConstantsPath, emailConstants);
            console.log(`   Updated email-registry EXPECTED_ESCROW_CLASS_ID → ${classIds.paylinkEmail}`);
        }
    }
    return { classIds };
}
/**
 * Recompile all paylink contracts offline using addresses from the registry.
 * No wallet, PXE, or on-chain transactions needed.
 */
async function recompilePaylinksOffline(options) {
    const { network, version } = options;
    const registryPath = options.registryPath ?? DEFAULT_REGISTRY_PATH;
    console.log(`\n🔄 Recompiling paylink contracts for ${network}...`);
    // Read addresses from registry
    if (!existsSync(registryPath)) {
        throw new Error(`Registry file not found at ${registryPath}`);
    }
    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const versionData = registry[version];
    if (!versionData) {
        throw new Error(`No data for version ${version} in registry`);
    }
    const usdcAddress = versionData.USDC?.address?.[network];
    const emailRegistryAddr = versionData.emailRegistry?.address?.[network];
    if (!usdcAddress) {
        throw new Error(`No USDC address found in registry for ${network}/${version}`);
    }
    console.log(`   USDC address: ${usdcAddress}`);
    if (emailRegistryAddr) {
        console.log(`   Email registry address: ${emailRegistryAddr}`);
    }
    const allPaylinks = ["paylink_email", "paylink_direct", "paylink_twitter", "paylink_zkp_name"];
    const { classIds } = await patchAndCompilePaylinks(usdcAddress, emailRegistryAddr, allPaylinks);
    console.log(`\n✅ Paylink recompilation complete. No on-chain transactions sent.`);
    console.log(`   Classes are assumed to already be registered on-chain.`);
    return {
        network,
        version,
        adminAccount: "",
        results: Object.entries(classIds).map(([name, classId]) => ({
            contractName: name,
            address: classId,
            artifactHash: "",
            skipped: false,
        })),
        errors: [],
    };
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
 * // Partial testnet deployment (email registry only)
 * await deployContracts({
 *   network: Network.TESTNET,
 *   version: "0.6.0",
 *   includes: ["emailRegistry"],
 *   adminSecretKey: Fr.fromString("0x..."),
 * })
 */
export async function deployContracts(options) {
    // Early return: recompile paylinks offline (no wallet/PXE/on-chain)
    if (options.recompilePaylinks) {
        return recompilePaylinksOffline(options);
    }
    const { network, version } = options;
    // Get network-specific defaults
    const networkDefaults = NETWORK_DEFAULTS[network];
    const nodeUrl = options.nodeUrl ?? networkDefaults.nodeUrl;
    const l1RpcUrl = options.l1RpcUrl ?? networkDefaults.l1RpcUrl;
    const l1ChainId = options.l1ChainId ?? networkDefaults.l1ChainId;
    const registryPath = options.registryPath ?? DEFAULT_REGISTRY_PATH;
    const timeout = options.timeout ?? (network === Network.SANDBOX ? undefined : TESTNET_TIMEOUT);
    // Network-specific env vars for email configuration
    const googleClientId = options.googleClientId ??
        (network === Network.SANDBOX
            ? process.env.GOOGLE_CLIENT_ID_SANDBOX
            : process.env.GOOGLE_CLIENT_ID_TESTNET) ??
        process.env.GOOGLE_CLIENT_ID;
    const backendUrl = options.backendUrl ??
        (network === Network.SANDBOX
            ? process.env.BACKEND_URL_SANDBOX
            : process.env.BACKEND_URL_TESTNET) ??
        process.env.BACKEND_URL ??
        "https://registry.obsidion.xyz/email";
    const useHardcodedArtifact = process.env.USE_HARDCODED_ARTIFACT === "true";
    const useLocalArtifactForToken = process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN === "true";
    console.log(`\n🚀 Starting deployment to ${network}...`);
    console.log(`   Version: ${version}`);
    console.log(`   Node URL: ${nodeUrl}`);
    const results = [];
    const errors = [];
    // ─────────────────────────────────────────────────────────────
    // A. Initialization
    // ─────────────────────────────────────────────────────────────
    console.log("\n📦 Step A: Initializing...");
    // Create Aztec node and wallet
    const node = createAztecNodeClient(nodeUrl);
    // proverEnabled: true only for testnet/mainnet (sandbox uses simulated proofs)
    const proverEnabled = network !== Network.SANDBOX;
    const wallet = await ObsidionWalletBackend.create(node, { proverEnabled });
    console.log(`   Connected to Aztec node (prover: ${proverEnabled ? "enabled" : "disabled"})`);
    // Create ContractService with in-memory storage
    const storage = new NodeContractServiceStorage(version, network);
    const contractService = ContractService.getInstance(storage, wallet.node, wallet.pxe, network, {
        useHardcodedArtifact,
        useLocalArtifactForToken,
    });
    // Load existing addresses from registry
    await loadRegistryIntoContractService(contractService, registryPath, version, network);
    // Create FPC deployer early
    const fpcDeployer = new FPCDeployer(wallet, contractService);
    // ─────────────────────────────────────────────────────────────
    // C. Admin Account Setup
    // ─────────────────────────────────────────────────────────────
    console.log("\n👤 Step C: Setting up admin account...");
    // Setup fee payment first (needed for admin deployment on testnet)
    let feePaymentMethod = await setupFeePaymentMethod(wallet, fpcDeployer, contractService, options);
    let adminAccount;
    const adminSalt = options.adminSalt ?? Fr.ONE;
    if (options.adminSecretKey) {
        // Use existing admin account
        console.log("   Loading existing admin account...");
        adminAccount = await wallet.getAdminAccount(options.adminSecretKey, adminSalt);
    }
    else {
        // Create new admin account
        const adminSecretKey = process.env.ADMIN_SECRET_KEY
            ? Fr.fromString(process.env.ADMIN_SECRET_KEY)
            : Fr.random();
        console.log("   Creating new admin account...");
        const { account } = await wallet.createAdminAccount(adminSecretKey, adminSalt, options.adminSigningKey, feePaymentMethod);
        adminAccount = account;
        if (!process.env.ADMIN_SECRET_KEY) {
            console.log(`   ⚠️  New admin secret key generated: ${adminSecretKey.toString()}`);
            console.log(`   ⚠️  Save this key to ADMIN_SECRET_KEY env var for future deployments!`);
        }
    }
    const adminAddress = adminAccount.getAddress();
    console.log(`   Admin account: ${adminAddress.toString()}`);
    // Save admin account to registry
    const adminArtifactHash = (await computeArtifactHash(SchnorrAccountContractArtifact)).toString();
    saveDeploymentProgress("adminAccount", adminAddress.toString(), adminArtifactHash, options);
    // Shared L1/FPC infrastructure (used by Step D and D2)
    let l1Client = options.l1Clients;
    let bridgeHandler;
    let fpcManager;
    // ─────────────────────────────────────────────────────────────
    // D. Sponsored FPC Deployment (Both sandbox and testnet)
    // ─────────────────────────────────────────────────────────────
    // Always deploy our own FPC for consistency across environments.
    // This ensures ObsidionFeeJuicePaymentMethod works everywhere.
    const shouldDeployOurFPC = shouldDeploy("sponsorFPC", options);
    if (shouldDeployOurFPC) {
        const existingFPCInRegistry = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC);
        // Check if FPC actually exists on-chain (registry might have stale address after sandbox restart)
        let fpcExistsOnChain = false;
        if (existingFPCInRegistry) {
            try {
                const instance = await node.getContract(existingFPCInRegistry);
                fpcExistsOnChain = instance !== undefined;
            }
            catch {
                fpcExistsOnChain = false;
            }
        }
        // NOTE: --force does NOT affect sponsorFPC because:
        // - Sandbox has limited fee juice supply for minting (one-time only)
        // - Redeploying sponsorFPC requires fresh fee juice bridging which will fail
        // If you need to deploy a modified sponsorFPC, restart the sandbox and redeploy everything.
        if (existingFPCInRegistry && fpcExistsOnChain && options.forceRedeploy) {
            console.log(`\n📦 Step D: Sponsored FPC already exists at ${existingFPCInRegistry}`);
            console.log(`   ⚠️  --force flag is ignored for sponsorFPC.`);
            console.log(`   ⚠️  Reason: Fee juice minting has limited supply per sandbox instance.`);
            console.log(`   ⚠️  To deploy a modified sponsorFPC, restart the sandbox and redeploy everything.`);
            results.push({
                contractName: "sponsorFPC",
                address: existingFPCInRegistry.toString(),
                artifactHash: "",
                skipped: true,
                reason: "Force redeploy not supported for sponsorFPC",
            });
            // Still set the existing FPC on wallet
            wallet.setOwnSponsorFPCAddress(existingFPCInRegistry);
            feePaymentMethod = undefined;
        }
        else if (!existingFPCInRegistry || !fpcExistsOnChain) {
            // Deploy if: no registry entry OR registry has stale address (sandbox was restarted)
            if (existingFPCInRegistry && !fpcExistsOnChain) {
                console.log(`\n📦 Step D: Sponsored FPC in registry (${existingFPCInRegistry}) not found on-chain`);
                console.log(`   📝 Sandbox was likely restarted. Deploying fresh FPC...`);
            }
            else {
                console.log("\n📦 Step D: Deploying Sponsored FPC...");
            }
            try {
                // Validate L1 config for non-sandbox (need either l1Clients, l1Mnemonic, or L1_PRIVATE_KEY)
                const l1PrivateKey = process.env.L1_PRIVATE_KEY;
                if (network !== Network.SANDBOX &&
                    !options.l1Clients &&
                    !options.l1Mnemonic &&
                    !l1PrivateKey) {
                    throw new Error("L1 configuration (l1Clients, l1Mnemonic, or L1_PRIVATE_KEY env) required for testnet/mainnet");
                }
                // Create or use existing L1 client
                if (!l1Client) {
                    // For sandbox, always use test mnemonic (pre-funded Anvil accounts)
                    // For testnet/mainnet, prefer L1_PRIVATE_KEY
                    const useL1PrivateKey = network !== Network.SANDBOX && l1PrivateKey;
                    if (useL1PrivateKey) {
                        // Use L1_PRIVATE_KEY env var (testnet/mainnet only)
                        const key = l1PrivateKey.startsWith("0x") ? l1PrivateKey : `0x${l1PrivateKey}`;
                        l1Client = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(key, l1RpcUrl, l1ChainId);
                    }
                    else {
                        // Use mnemonic (default for sandbox, fallback for others)
                        l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(options.l1Mnemonic || "test test test test test test test test test test test junk", options.l1HdIndex || 0, l1RpcUrl, l1ChainId);
                    }
                }
                bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId);
                fpcManager = new FPCManager(wallet, fpcDeployer, bridgeHandler, adminAccount, contractService);
                const ourFPC = await fpcManager.deploySponsoredFPCWithFunding({
                    network,
                    existingSponsoredPaymentMethod: feePaymentMethod,
                    bridgeTimeoutSeconds: network === Network.SANDBOX ? 120 : 600,
                });
                // Set our FPC on wallet - subsequent operations will use wallet's default
                // (ObsidionFeeJuicePaymentMethod via getDefaultSendOptions)
                wallet.setOwnSponsorFPCAddress(ourFPC.address);
                // Clear feePaymentMethod - createSendOptions/createDeployOptions will use wallet defaults
                feePaymentMethod = undefined;
                const sponsorFPCArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC);
                const artifactHash = (await computeArtifactHash(sponsorFPCArtifact)).toString();
                saveDeploymentProgress(DEFAULT_CONTRACTS.sponsorFPC, ourFPC.address.toString(), artifactHash, options);
                results.push({
                    contractName: DEFAULT_CONTRACTS.sponsorFPC,
                    address: ourFPC.address.toString(),
                    artifactHash,
                    skipped: false,
                });
                console.log(`   ✅ Sponsored FPC deployed at: ${ourFPC.address.toString()}`);
            }
            catch (error) {
                const errorMsg = error instanceof Error ? error.message : String(error);
                console.error(`   ❌ Failed to deploy Sponsored FPC: ${errorMsg}`);
                errors.push({ contractName: "sponsorFPC", error: errorMsg });
            }
        }
        else {
            // existingFPCInRegistry && fpcExistsOnChain && !forceRedeploy
            console.log(`\n📦 Step D: Sponsored FPC already exists at ${existingFPCInRegistry}, skipping...`);
            results.push({
                contractName: "sponsorFPC",
                address: existingFPCInRegistry.toString(),
                artifactHash: "",
                skipped: true,
                reason: "Already deployed",
            });
            // Set the existing FPC on wallet
            wallet.setOwnSponsorFPCAddress(existingFPCInRegistry);
            feePaymentMethod = undefined;
        }
    }
    // ─────────────────────────────────────────────────────────────
    // D2. ObsidionFPC Deployment
    // ─────────────────────────────────────────────────────────────
    const shouldDeployObsidionFPC = shouldDeploy(DEFAULT_CONTRACTS.obsidionFPC, options);
    if (shouldDeployObsidionFPC) {
        const operatorKeyHex = options.operatorPrivateKey ?? process.env.OBSIDION_FPC_OPERATOR_KEY;
        if (!operatorKeyHex) {
            console.log("\n📦 Step D2: Skipping ObsidionFPC — no operator key provided " +
                "(set --operatorPrivateKey or OBSIDION_FPC_OPERATOR_KEY env var)");
        }
        else {
            // Ensure Aztec's deterministic SponsoredFPC is registered with PXE
            // (needed by sendEmptyTxs which uses it internally for block advancement)
            try {
                const { getSponsoredFPCInstance } = await import("@obsidion/sdk");
                const { SponsoredFPCContract } = await import("@aztec/noir-contracts.js/SponsoredFPC");
                const sponsoredInstance = await getSponsoredFPCInstance();
                await wallet.pxe.registerContract({
                    instance: sponsoredInstance,
                    artifact: SponsoredFPCContract.artifact,
                });
            }
            catch {
                // Already registered or not available — not critical
            }
            const existingObsidionFPC = await contractService.getContractAddress(DEFAULT_CONTRACTS.obsidionFPC);
            let obsidionFpcExistsOnChain = false;
            if (existingObsidionFPC) {
                try {
                    const instance = await node.getContract(existingObsidionFPC);
                    obsidionFpcExistsOnChain = instance !== undefined;
                }
                catch {
                    obsidionFpcExistsOnChain = false;
                }
            }
            if (existingObsidionFPC && obsidionFpcExistsOnChain && !options.forceRedeploy) {
                console.log(`\n📦 Step D2: ObsidionFPC already exists at ${existingObsidionFPC}, skipping...`);
                results.push({
                    contractName: DEFAULT_CONTRACTS.obsidionFPC,
                    address: existingObsidionFPC.toString(),
                    artifactHash: "",
                    skipped: true,
                    reason: "Already deployed",
                });
            }
            else {
                if (existingObsidionFPC && !obsidionFpcExistsOnChain) {
                    console.log(`\n📦 Step D2: ObsidionFPC in registry (${existingObsidionFPC}) not found on-chain`);
                    console.log(`   📝 Sandbox was likely restarted. Deploying fresh ObsidionFPC...`);
                }
                else {
                    console.log("\n📦 Step D2: Deploying ObsidionFPC...");
                }
                try {
                    const operatorKeyBytes = Buffer.from(operatorKeyHex.replace(/^0x/, ""), "hex");
                    if (operatorKeyBytes.length !== 32) {
                        throw new Error(`Operator private key must be 32 bytes, got ${operatorKeyBytes.length}`);
                    }
                    const operatorSigner = new ObsidionSigner(operatorKeyBytes);
                    const { x: operatorPubkeyX, y: operatorPubkeyY } = await operatorSigner.getPublicKeyFr();
                    const certChainVkeyHash = await getAppAttestCertChainVkeyHash();
                    // Ensure L1 infrastructure is available (create if Step D was skipped)
                    if (!l1Client) {
                        const l1PrivateKey = process.env.L1_PRIVATE_KEY;
                        if (network !== Network.SANDBOX && !options.l1Mnemonic && !l1PrivateKey) {
                            throw new Error("L1 configuration (l1Mnemonic or L1_PRIVATE_KEY env) required for ObsidionFPC funding");
                        }
                        const useL1PrivateKey = network !== Network.SANDBOX && l1PrivateKey;
                        if (useL1PrivateKey) {
                            const key = l1PrivateKey.startsWith("0x") ? l1PrivateKey : `0x${l1PrivateKey}`;
                            l1Client = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(key, l1RpcUrl, l1ChainId);
                        }
                        else {
                            l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(options.l1Mnemonic || "test test test test test test test test test test test junk", options.l1HdIndex || 0, l1RpcUrl, l1ChainId);
                        }
                    }
                    if (!bridgeHandler) {
                        bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId);
                    }
                    if (!fpcManager) {
                        fpcManager = new FPCManager(wallet, fpcDeployer, bridgeHandler, adminAccount, contractService);
                    }
                    // Use our own funded SponsorFPC as fee payer (feePaymentMethod was cleared after Step D)
                    const ownFpcAddress = wallet.getOwnSponsorFPCAddress();
                    let obsidionFpcFeeMethod = feePaymentMethod;
                    if (!obsidionFpcFeeMethod && ownFpcAddress) {
                        obsidionFpcFeeMethod = new ObsidionFeeJuicePaymentMethod(ownFpcAddress, GasSettings.fallback({ maxFeesPerGas: await wallet.node.getCurrentMinFees() }));
                    }
                    const obsidionFPC = await fpcManager.deployAndFundObsidionFPC(adminAddress, operatorPubkeyX, operatorPubkeyY, certChainVkeyHash, {
                        network,
                        existingSponsoredPaymentMethod: obsidionFpcFeeMethod,
                        bridgeTimeoutSeconds: network === Network.SANDBOX ? 120 : 600,
                    });
                    const obsidionFPCArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionFPC);
                    const artifactHash = (await computeArtifactHash(obsidionFPCArtifact)).toString();
                    saveDeploymentProgress(DEFAULT_CONTRACTS.obsidionFPC, obsidionFPC.address.toString(), artifactHash, options);
                    results.push({
                        contractName: DEFAULT_CONTRACTS.obsidionFPC,
                        address: obsidionFPC.address.toString(),
                        artifactHash,
                        skipped: false,
                    });
                    console.log(`   ✅ ObsidionFPC deployed at: ${obsidionFPC.address.toString()}`);
                }
                catch (error) {
                    const errorMsg = error instanceof Error ? error.message : String(error);
                    console.error(`   ❌ Failed to deploy ObsidionFPC: ${errorMsg}`);
                    errors.push({ contractName: DEFAULT_CONTRACTS.obsidionFPC, error: errorMsg });
                }
            }
        }
    }
    // After Step D/D2, our FPC should be set on wallet (either from registry or newly deployed).
    // Clear feePaymentMethod - subsequent operations will use wallet.getDefaultSendOptions().
    if (wallet.getOwnSponsorFPCAddress()) {
        feePaymentMethod = undefined;
    }
    else if (options.sponsoredFpcAddress) {
        // FPC deployment failed but we have a bootstrap FPC — keep using it for remaining deploys
        console.log("   ⚠️  Our FPC not deployed, continuing with Aztec's SponsoredFPC for remaining deploys");
        // DON'T use setOwnSponsorFPCAddress — that uses our custom artifact which is incompatible
        // Keep feePaymentMethod as the SponsoredFeePaymentMethod from bootstrap
    }
    // ─────────────────────────────────────────────────────────────
    // E. Contract Deployments
    // ─────────────────────────────────────────────────────────────
    console.log("\n📦 Step E: Deploying contracts...");
    // Helper to deploy a contract with idempotency check
    const deployIfNeeded = async (contractName, deployFn, getArtifact) => {
        if (!shouldDeploy(contractName, options)) {
            return;
        }
        // Idempotency check
        if (!options.forceRedeploy) {
            const existing = await contractService.getContractAddress(contractName);
            if (existing) {
                console.log(`   ${contractName} already deployed at ${existing}, skipping...`);
                results.push({
                    contractName,
                    address: existing.toString(),
                    artifactHash: "",
                    skipped: true,
                    reason: "Already deployed",
                });
                return;
            }
        }
        try {
            console.log(`   Deploying ${contractName}...`);
            const { address } = await deployFn();
            const artifact = await getArtifact();
            const artifactHash = (await computeArtifactHash(artifact)).toString();
            saveDeploymentProgress(contractName, address.toString(), artifactHash, options);
            results.push({
                contractName,
                address: address.toString(),
                artifactHash,
                skipped: false,
            });
            console.log(`   ✅ ${contractName} deployed at: ${address.toString()}`);
        }
        catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            console.error(`   ❌ Failed to deploy ${contractName}: ${errorMsg}`);
            errors.push({ contractName, error: errorMsg });
        }
    };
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
    let emailRegistryAddress = null;
    await deployIfNeeded(DEFAULT_CONTRACTS.emailRegistry, async () => {
        if (!googleClientId || !backendUrl) {
            throw new Error("GOOGLE_CLIENT_ID or BACKEND_URL is not set");
        }
        const networkId = (await (await wallet.node.getBlock(BlockNumber(1)))?.hash())?.toString() || "";
        const emailRegistryServer = new EmailRegistryServer(wallet, adminAccount, networkId, contractService);
        const contract = await emailRegistryServer.deployEmailRegistry();
        emailRegistryAddress = contract.address;
        // Batch add all AUDs + JWKs in a single tx
        const appleAud = process.env.APPLE_AUD || "xyz.obsidion.mobile";
        console.log("   Adding AUDs and JWKs to email registry...");
        const pkr = new PublicKeyRegistry();
        const publicKeys = await pkr.getPublicKeys();
        const jwkIds = publicKeys.filter((k) => k.jwk_id != null).map((k) => BigInt(k.jwk_id));
        await emailRegistryServer.batchAddAudsAndJWKs([googleClientId, appleAud], jwkIds);
        return { address: contract.address };
    }, () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.emailRegistry));
    // Get email registry address if not deployed but needed for paylink
    if (!emailRegistryAddress) {
        const storedAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.emailRegistry);
        emailRegistryAddress = storedAddress ?? null;
    }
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
    await deployIfNeeded(DEFAULT_CONTRACTS.obsidionAccount, async () => {
        const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount);
        const deployOptions = await createDeployOptions(wallet, adminAddress, feePaymentMethod, {
            skipClassPublication: false,
        });
        const { contract } = await ObsidionAccountContract.deploy(wallet, artifact).send(deployOptions);
        return { address: contract.address };
    }, () => contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount));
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
    // F0. Deploy L1 bridge infrastructure
    // ─────────────────────────────────────────────────────────────
    let l1PortalAddress = options.portalAddress;
    let l1TokenAddress;
    let l1FactoryAddress;
    // Load existing L1 addresses from local registry file (the remote ContractService
    // registry may not have L1 addresses, so read directly from the JSON file).
    // Skip when --force + --deployL1 so that L1 contracts get redeployed fresh.
    const skipL1Load = options.forceRedeploy && options.deployL1;
    try {
        const regPath = options.registryPath || DEFAULT_REGISTRY_PATH;
        const regData = JSON.parse(readFileSync(regPath, "utf8"));
        const l1Addrs = regData?.l1Addresses?.[network];
        if (l1Addrs && !skipL1Load) {
            if (!l1PortalAddress && l1Addrs.portal)
                l1PortalAddress = l1Addrs.portal;
            if (!l1TokenAddress && l1Addrs.token)
                l1TokenAddress = l1Addrs.token;
            if (!l1FactoryAddress && l1Addrs.factory)
                l1FactoryAddress = l1Addrs.factory;
        }
    }
    catch { }
    if (options.deployL1 && !l1PortalAddress) {
        console.log(`\n📦 Step F0: Deploying L1 bridge infrastructure (${network})...`);
        try {
            const { createPublicClient, createWalletClient, http } = await import("viem");
            const { privateKeyToAccount } = await import("viem/accounts");
            const { foundry, sepolia } = await import("viem/chains");
            const { deployBridgeContracts, mintTestTokens } = await import("@obsidion/l1-bridge");
            const isSandbox = network === Network.SANDBOX;
            const l1Chain = isSandbox ? foundry : sepolia;
            const l1PrivateKey = (isSandbox
                ? process.env.L1_PRIVATE_KEY_SANDBOX ?? process.env.L1_PRIVATE_KEY
                : process.env.L1_PRIVATE_KEY);
            if (!l1PrivateKey)
                throw new Error("L1_PRIVATE_KEY env var is required for L1 deployment");
            const relayerAccount = privateKeyToAccount(l1PrivateKey.startsWith("0x") ? l1PrivateKey : `0x${l1PrivateKey}`);
            const l1Public = createPublicClient({ chain: l1Chain, transport: http(l1RpcUrl) });
            const l1Wallet = createWalletClient({
                account: relayerAccount,
                chain: l1Chain,
                transport: http(l1RpcUrl),
            });
            const nodeInfo = await node.getNodeInfo();
            const registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString();
            const l1Deployment = await deployBridgeContracts(l1Wallet, l1Public, registryAddress);
            l1PortalAddress = l1Deployment.tokenPortal;
            l1TokenAddress = l1Deployment.testToken;
            l1FactoryAddress = l1Deployment.stealthDepositFactory;
            console.log(`   ✅ TokenPortal: ${l1PortalAddress}`);
            console.log(`   ✅ MockERC20:   ${l1TokenAddress}`);
            console.log(`   ✅ Factory:     ${l1FactoryAddress}`);
            // Save L1 addresses to registry
            saveL1Addresses(network, {
                token: l1TokenAddress,
                portal: l1PortalAddress,
                factory: l1FactoryAddress,
            }, options.registryPath);
            // Mint test tokens to depositor if address is available
            const depositorAddr = process.env.DEPOSITOR_ADDRESS?.startsWith("0x")
                ? process.env.DEPOSITOR_ADDRESS
                : options.depositorAddress?.startsWith("0x")
                    ? options.depositorAddress
                    : isSandbox
                        ? "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
                        : undefined; // Anvil account #1 default for sandbox
            if (depositorAddr) {
                const depositor = depositorAddr;
                const mintAmount = 10000n * 10n ** 6n; // 10,000 USDC (6 decimals)
                // Send ETH for gas
                if (isSandbox) {
                    const ethAmount = 10n * 10n ** 18n; // 10 ETH
                    const ethTxHash = await l1Wallet.sendTransaction({
                        to: depositor,
                        value: ethAmount,
                        chain: l1Chain,
                    });
                    await l1Public.waitForTransactionReceipt({ hash: ethTxHash });
                    console.log(`   ✅ Sent 10 ETH to depositor ${depositor}`);
                }
                else {
                    const depositorBalance = await l1Public.getBalance({ address: depositor });
                    const minBalance = 10n ** 17n; // 0.1 ETH
                    if (depositorBalance < minBalance) {
                        const ethTxHash = await l1Wallet.sendTransaction({
                            to: depositor,
                            value: minBalance,
                            chain: l1Chain,
                        });
                        await l1Public.waitForTransactionReceipt({ hash: ethTxHash });
                        console.log(`   ✅ Sent 0.1 ETH to depositor ${depositor}`);
                    }
                    else {
                        console.log(`   ✅ Depositor already has sufficient ETH (${depositorBalance})`);
                    }
                }
                await mintTestTokens(l1Wallet, l1Public, l1TokenAddress, depositor, mintAmount);
                console.log(`   ✅ Minted 10,000 USDC to depositor ${depositor}`);
            }
        }
        catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            console.error(`   ❌ L1 deployment failed: ${errorMsg}`);
            errors.push({ contractName: "l1-bridge", error: errorMsg });
        }
    }
    // ─────────────────────────────────────────────────────────────
    // F. Token Deployments
    // ─────────────────────────────────────────────────────────────
    const shouldDeployTokens = options.deployLocalTokens || (options.deployTokens && options.deployTokens.length > 0);
    const tokensToDeploySet = options.deployTokens
        ? new Set(options.deployTokens.map((t) => t.toUpperCase()))
        : null;
    if (shouldDeployTokens) {
        console.log(`\n📦 Step F: Deploying bridge + tokens${tokensToDeploySet ? ` (${[...tokensToDeploySet].join(", ")})` : ""}...`);
        try {
            // Build send options with fee payment (uses bootstrap FPC if our FPC isn't deployed)
            const tokenSendOptions = await createSendOptions(wallet, adminAddress, feePaymentMethod);
            // When force-redeploying, old USDC/bridge artifacts may not match the on-chain version.
            // Remove stale addresses so TokenService.create doesn't try to register them.
            if (options.forceRedeploy) {
                await contractService.removeContract("USDC");
                await contractService.removeContract("obsidionTokenBridge");
            }
            // Deploy token bridge (minter for USDC)
            const usdcService = await TokenService.create(wallet, adminAccount, "USDC");
            const bridgeService = await TokenBridgeService.create(wallet, adminAccount, usdcService);
            const bridgeArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionTokenBridge);
            const storedBridge = await contractService.getContractAddress(DEFAULT_CONTRACTS.obsidionTokenBridge);
            let bridgeAddress;
            if (!storedBridge || options.forceRedeploy) {
                const { EthAddress } = await import("@aztec/aztec.js/addresses");
                const portalEthAddress = l1PortalAddress
                    ? EthAddress.fromString(l1PortalAddress)
                    : EthAddress.ZERO;
                const bridgeL1ChainId = l1PortalAddress ? BigInt(l1ChainId) : 0n;
                const bridge = await bridgeService.deployBridge(adminAccount.getAddress(), portalEthAddress, bridgeL1ChainId, { sendOptions: tokenSendOptions });
                bridgeAddress = bridge.address;
                const bridgeArtifactHash = (await computeArtifactHash(bridgeArtifact)).toString();
                saveDeploymentProgress("obsidionTokenBridge", bridge.address.toString(), bridgeArtifactHash, options);
                results.push({
                    contractName: "obsidionTokenBridge",
                    address: bridge.address.toString(),
                    artifactHash: bridgeArtifactHash,
                    skipped: false,
                });
                console.log(`   ✅ Token Bridge deployed at: ${bridge.address.toString()}`);
            }
            else {
                bridgeAddress = storedBridge;
                console.log(`   Token Bridge already deployed at ${storedBridge}, skipping...`);
            }
            // Deploy USDC with bridge as minter
            const shouldDeployUsdc = !tokensToDeploySet || tokensToDeploySet.has("USDC");
            const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC);
            const artifactHash = (await computeArtifactHash(tokenArtifact)).toString();
            const existingUsdc = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC);
            if (shouldDeployUsdc && (!existingUsdc || options.forceRedeploy)) {
                const deployed = await usdcService.deployToken("USDC", "USDC", 6, {
                    minter: bridgeAddress ?? adminAccount.getAddress(),
                    sendOptions: tokenSendOptions,
                });
                saveDeploymentProgress("USDC", deployed.address.toString(), artifactHash, options);
                results.push({
                    contractName: "USDC",
                    address: deployed.address.toString(),
                    artifactHash,
                    skipped: false,
                });
                console.log(`   ✅ USDC deployed at: ${deployed.address.toString()}`);
                // Set token on bridge so drip_to_private works
                if (bridgeAddress) {
                    await bridgeService.setToken(deployed.address, { sendOptions: tokenSendOptions });
                    console.log(`   ✅ Bridge token set to USDC`);
                }
            }
            else {
                console.log(`   USDC already deployed at ${existingUsdc}, skipping...`);
            }
        }
        catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            console.error(`   ❌ Failed to deploy bridge/tokens: ${errorMsg}`);
            errors.push({ contractName: "tokens", error: errorMsg });
        }
    }
    else if (options.tokenAddresses) {
        // Use pre-deployed token addresses
        console.log("\n📦 Step F: Registering pre-deployed tokens...");
        const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC);
        const artifactHash = (await computeArtifactHash(tokenArtifact)).toString();
        if (options.tokenAddresses.USDC) {
            saveDeploymentProgress("USDC", options.tokenAddresses.USDC, artifactHash, options);
        }
        if (options.tokenAddresses.DAI) {
            saveDeploymentProgress("DAI", options.tokenAddresses.DAI, artifactHash, options);
        }
        if (options.tokenAddresses.WETH) {
            saveDeploymentProgress("WETH", options.tokenAddresses.WETH, artifactHash, options);
        }
        console.log("   ✅ Token addresses registered");
    }
    // ─────────────────────────────────────────────────────────────
    // F2. Initialize L1 portal → L2 bridge link
    // ─────────────────────────────────────────────────────────────
    // Resolve bridge address from the local JSON file (saveDeploymentProgress writes here,
    // but ContractService's in-memory map may not have the freshly deployed address yet)
    let l2BridgeAddress;
    try {
        const regPath = options.registryPath || DEFAULT_REGISTRY_PATH;
        const regData = JSON.parse(readFileSync(regPath, "utf8"));
        l2BridgeAddress = regData[options.version]?.obsidionTokenBridge?.address?.[network];
    }
    catch { }
    if (!l1PortalAddress || !l2BridgeAddress || !l1TokenAddress) {
        console.log(`\n📦 Step F2: Skipping portal init (portal=${!!l1PortalAddress}, bridge=${!!l2BridgeAddress}, token=${!!l1TokenAddress})`);
    }
    else {
        try {
            const { createPublicClient, createWalletClient, http } = await import("viem");
            const { privateKeyToAccount } = await import("viem/accounts");
            const { foundry, sepolia } = await import("viem/chains");
            const { initializePortal } = await import("@obsidion/l1-bridge");
            const isSandbox = network === Network.SANDBOX;
            const l1Chain = isSandbox ? foundry : sepolia;
            const _l1Key = (isSandbox
                ? process.env.L1_PRIVATE_KEY_SANDBOX ?? process.env.L1_PRIVATE_KEY
                : process.env.L1_PRIVATE_KEY);
            if (_l1Key) {
                const relayerAccount = privateKeyToAccount(_l1Key.startsWith("0x") ? _l1Key : `0x${_l1Key}`);
                const l1Public = createPublicClient({ chain: l1Chain, transport: http(l1RpcUrl) });
                const l1Wallet = createWalletClient({
                    account: relayerAccount,
                    chain: l1Chain,
                    transport: http(l1RpcUrl),
                });
                // Check if portal is already initialized before calling initialize()
                const isInitialized = await l1Public.readContract({
                    address: l1PortalAddress,
                    abi: [
                        {
                            name: "initialized",
                            type: "function",
                            inputs: [],
                            outputs: [{ type: "bool" }],
                            stateMutability: "view",
                        },
                    ],
                    functionName: "initialized",
                });
                if (isInitialized) {
                    console.log(`\n📦 Step F2: L1 portal already initialized, skipping`);
                }
                else {
                    console.log(`\n📦 Step F2: Initializing L1 portal → L2 bridge link...`);
                    const nodeInfo = await node.getNodeInfo();
                    const registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString();
                    await initializePortal(l1Wallet, l1Public, l1PortalAddress, registryAddress, l1TokenAddress, AztecAddress.fromString(l2BridgeAddress));
                    console.log(`   ✅ L1 portal initialized (linked to L2 bridge ${l2BridgeAddress.slice(0, 10)}...)`);
                }
            }
        }
        catch (initErr) {
            console.error(`   ⚠️ Portal initialization failed:`, initErr instanceof Error ? initErr.message : initErr);
        }
    }
    // ─────────────────────────────────────────────────────────────
    // G. Paylink contracts: patch, compile, register class, update IDs
    // ─────────────────────────────────────────────────────────────
    const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC);
    // Respect includes/excludes for paylink contracts (camelCase names in DEFAULT_CONTRACTS)
    const contractDirs = ["paylink_email", "paylink_direct"].filter((dir) => {
        const contractName = dir.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
        return shouldDeploy(contractName, options);
    });
    const shouldBuildPaylink = contractDirs.length > 0 && (emailRegistryAddress || usdcAddress);
    if (shouldBuildPaylink) {
        console.log("\n📦 Step G: Paylink compile + hardcoded ID update...");
        try {
            const { classIds } = await patchAndCompilePaylinks(usdcAddress?.toString(), emailRegistryAddress?.toString(), contractDirs);
            for (const contractDir of contractDirs) {
                const contractName = contractDir.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
                const classId = classIds[contractName];
                if (!classId)
                    continue;
                results.push({
                    contractName: contractName,
                    address: classId,
                    artifactHash: "",
                    skipped: false,
                });
            }
            console.log("   ✅ Paylink compile complete");
        }
        catch (error) {
            console.warn(`   ⚠️  Paylink compile failed: ${error instanceof Error ? error.message : error}`);
        }
    }
    // ─────────────────────────────────────────────────────────────
    // Summary
    // ─────────────────────────────────────────────────────────────
    console.log("\n" + "=".repeat(60));
    console.log("📊 Deployment Summary");
    console.log("=".repeat(60));
    console.log(`   Network: ${network}`);
    console.log(`   Version: ${version}`);
    console.log(`   Admin: ${adminAddress.toString()}`);
    console.log("");
    const deployed = results.filter((r) => !r.skipped);
    const skipped = results.filter((r) => r.skipped);
    if (deployed.length > 0) {
        console.log(`   ✅ Deployed (${deployed.length}):`);
        for (const r of deployed) {
            console.log(`      - ${r.contractName}: ${r.address}`);
        }
    }
    if (skipped.length > 0) {
        console.log(`   ⏭️  Skipped (${skipped.length}):`);
        for (const r of skipped) {
            console.log(`      - ${r.contractName}: ${r.reason}`);
        }
    }
    if (errors.length > 0) {
        console.log(`   ❌ Errors (${errors.length}):`);
        for (const e of errors) {
            console.log(`      - ${e.contractName}: ${e.error}`);
        }
    }
    console.log("");
    console.log(`   Registry: ${registryPath}`);
    console.log("=".repeat(60));
    return {
        network,
        version,
        adminAccount: adminAddress.toString(),
        results,
        errors,
    };
}
//# sourceMappingURL=deploy.js.map