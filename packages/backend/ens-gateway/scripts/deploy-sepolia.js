#!/usr/bin/env tsx
/**
 * Sepolia Deployment Script for ENS Resolver
 *
 * Deploys ObsidionStealthResolver to Sepolia (or reuses existing),
 * registers a .eth name via commit-reveal, creates a subdomain,
 * and sets the resolver on it.
 *
 * Prerequisites:
 *   1. Build contracts: cd packages/l1-bridge && forge build
 *   2. Deploy L1 bridge: cd packages/l1-bridge && pnpm deploy:sepolia
 *   3. Create .env with required variables (see .env.example)
 *   4. Fund the deployer with Sepolia ETH
 *
 * Usage: pnpm deploy:sepolia
 */
import "dotenv/config";
import { createPublicClient, createWalletClient, http, formatEther, namehash, labelhash, } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { randomBytes } from "crypto";
import { ContractService, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION, Network, } from "@obsidion/contracts";
// Reuse from l1-bridge
import { loadArtifact } from "../../../l1-bridge/src/index.js";
// Reuse from local setup utils
import { CANONICAL_ENS_ADDRESS, ENSRegistryAbi } from "./local-ens-setup/ens-utils.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// ── Sepolia ENS contract addresses ──────────────────────────────────────────
// https://docs.ens.domains/learn/deployments
const ETH_REGISTRAR_CONTROLLER = "0xFED6a969AaA60E4961FCD3EBF1A2e8913ac65B72";
// Minimal ABI for the ETHRegistrarController (only functions we need)
const ETHRegistrarControllerAbi = [
    {
        name: "available",
        type: "function",
        inputs: [{ name: "name", type: "string" }],
        outputs: [{ name: "", type: "bool" }],
        stateMutability: "view",
    },
    {
        name: "rentPrice",
        type: "function",
        inputs: [
            { name: "name", type: "string" },
            { name: "duration", type: "uint256" },
        ],
        outputs: [
            {
                name: "price",
                type: "tuple",
                components: [
                    { name: "base", type: "uint256" },
                    { name: "premium", type: "uint256" },
                ],
            },
        ],
        stateMutability: "view",
    },
    {
        name: "minCommitmentAge",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
    },
    {
        name: "makeCommitment",
        type: "function",
        inputs: [
            { name: "name", type: "string" },
            { name: "owner", type: "address" },
            { name: "duration", type: "uint256" },
            { name: "secret", type: "bytes32" },
            { name: "resolver", type: "address" },
            { name: "data", type: "bytes[]" },
            { name: "reverseRecord", type: "bool" },
            { name: "ownerControlledFuses", type: "uint16" },
        ],
        outputs: [{ name: "", type: "bytes32" }],
        stateMutability: "pure",
    },
    {
        name: "commit",
        type: "function",
        inputs: [{ name: "commitment", type: "bytes32" }],
        outputs: [],
        stateMutability: "nonpayable",
    },
    {
        name: "register",
        type: "function",
        inputs: [
            { name: "name", type: "string" },
            { name: "owner", type: "address" },
            { name: "duration", type: "uint256" },
            { name: "secret", type: "bytes32" },
            { name: "resolver", type: "address" },
            { name: "data", type: "bytes[]" },
            { name: "reverseRecord", type: "bool" },
            { name: "ownerControlledFuses", type: "uint16" },
        ],
        outputs: [],
        stateMutability: "payable",
    },
];
function header(title) {
    console.log("\n" + "=".repeat(60));
    console.log(`  ${title}`);
    console.log("=".repeat(60));
}
async function loadL1Addresses() {
    const network = process.env.NETWORK ?? Network.TESTNET;
    const registryUrl = process.env.ADDRESS_REGISTRY_URL;
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network);
    const cs = ContractService.getInstance(storage, undefined, undefined, network, undefined, registryUrl);
    const l1 = await cs.getL1Addresses();
    ContractService.resetInstance();
    if (!l1.factory || !l1.portal || !l1.token) {
        console.error("  ERROR: L1 bridge addresses not found in address registry.");
        process.exit(1);
    }
    return {
        factory: l1.factory,
        portal: l1.portal,
        token: l1.token,
    };
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
async function main() {
    console.log("\n" + "=".repeat(60));
    console.log("  ENS Resolver — Sepolia Deployment");
    console.log("=".repeat(60));
    // ── Phase 0: Validate config ──────────────────────────────────────────────
    header("Phase 0: Config Validation");
    const rpcUrl = process.env.SEPOLIA_RPC_URL;
    const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;
    const signerKey = process.env.GATEWAY_SIGNER_PRIVATE_KEY;
    const gatewayUrl = process.env.GATEWAY_URL;
    const maxResponseAge = BigInt(process.env.MAX_RESPONSE_AGE ?? "300");
    const ensLabel = process.env.ENS_LABEL;
    const ensSubdomain = process.env.ENS_SUBDOMAIN ?? "kz";
    const registrationDuration = BigInt(process.env.REGISTRATION_DURATION ?? "31536000"); // 1 year
    const existingResolverAddress = process.env.RESOLVER_ADDRESS;
    if (!rpcUrl) {
        console.error("  ERROR: SEPOLIA_RPC_URL not set in .env");
        process.exit(1);
    }
    if (!deployerKey) {
        console.error("  ERROR: DEPLOYER_PRIVATE_KEY not set in .env");
        process.exit(1);
    }
    if (!signerKey) {
        console.error("  ERROR: GATEWAY_SIGNER_PRIVATE_KEY not set in .env");
        process.exit(1);
    }
    if (!gatewayUrl) {
        console.error("  ERROR: GATEWAY_URL not set in .env");
        console.error("  Example: https://your-gateway.example.com/{sender}/{data}");
        process.exit(1);
    }
    if (!ensLabel) {
        console.error("  ERROR: ENS_LABEL not set in .env");
        console.error('  Example: ENS_LABEL=obsi  (registers "obsi.eth")');
        process.exit(1);
    }
    const l1Addresses = await loadL1Addresses();
    const fullDomain = `${ensLabel}.eth`;
    const resolverDomain = `${ensSubdomain}.${fullDomain}`;
    console.log(`  RPC URL:     ${rpcUrl}`);
    console.log(`  Gateway:     ${gatewayUrl}`);
    console.log(`  ENS name:    ${fullDomain}`);
    console.log(`  Subdomain:   ${resolverDomain}`);
    console.log(`  Factory:     ${l1Addresses.factory}`);
    console.log(`  Portal:      ${l1Addresses.portal}`);
    console.log(`  Token:       ${l1Addresses.token}`);
    if (existingResolverAddress) {
        console.log(`  Resolver:    ${existingResolverAddress} (reusing existing)`);
    }
    console.log("  Config OK");
    // ── Phase 1: Create clients ───────────────────────────────────────────────
    header("Phase 1: Connect to Sepolia");
    const deployerAccount = privateKeyToAccount(deployerKey);
    const signerAccount = privateKeyToAccount(signerKey);
    const publicClient = createPublicClient({
        chain: sepolia,
        transport: http(rpcUrl),
    });
    const walletClient = createWalletClient({
        account: deployerAccount,
        chain: sepolia,
        transport: http(rpcUrl),
    });
    const chainId = await publicClient.getChainId();
    if (chainId !== 11155111) {
        console.error(`  ERROR: Expected Sepolia (chain 11155111), got chain ${chainId}`);
        process.exit(1);
    }
    console.log(`  Chain ID:  ${chainId} (Sepolia)`);
    console.log(`  Deployer:  ${deployerAccount.address}`);
    console.log(`  Signer:    ${signerAccount.address}`);
    // ── Phase 2: Check balance ────────────────────────────────────────────────
    header("Phase 2: Balance Check");
    const balance = await publicClient.getBalance({ address: deployerAccount.address });
    console.log(`  Balance: ${formatEther(balance)} ETH`);
    if (balance < 50000000000000000n) {
        console.error("  WARNING: Balance is low (< 0.05 ETH). Deployment may fail.");
        console.error("  Get Sepolia ETH from:");
        console.error("    https://www.alchemy.com/faucets/ethereum-sepolia");
        console.error("    https://faucets.chain.link/sepolia");
    }
    // ── Phase 3: Deploy or reuse resolver ─────────────────────────────────────
    header("Phase 3: ObsidionStealthResolver");
    let resolverAddress;
    if (existingResolverAddress) {
        resolverAddress = existingResolverAddress;
        console.log(`  Reusing existing resolver: ${resolverAddress}`);
    }
    else {
        const resolverArtifact = loadArtifact("ObsidionStealthResolver");
        const resolverHash = await walletClient.deployContract({
            abi: resolverArtifact.abi,
            bytecode: resolverArtifact.bytecode,
            args: [signerAccount.address, [gatewayUrl], maxResponseAge],
        });
        console.log(`  Deploy tx: ${resolverHash}`);
        console.log("  Waiting for confirmation...");
        const resolverReceipt = await publicClient.waitForTransactionReceipt({ hash: resolverHash });
        resolverAddress = resolverReceipt.contractAddress;
        console.log(`  Resolver deployed at: ${resolverAddress}`);
    }
    console.log(`  Etherscan: https://sepolia.etherscan.io/address/${resolverAddress}`);
    // ── Phase 4: Register .eth name (commit-reveal) ──────────────────────────
    header("Phase 4: Register ENS .eth Name");
    // Check if deployer already owns this name
    const ethDomainNode = namehash(fullDomain);
    const existingOwner = (await publicClient.readContract({
        address: CANONICAL_ENS_ADDRESS,
        abi: ENSRegistryAbi,
        functionName: "owner",
        args: [ethDomainNode],
    }));
    if (existingOwner.toLowerCase() === deployerAccount.address.toLowerCase()) {
        console.log(`  Already own ${fullDomain}, skipping registration`);
    }
    else {
        // Check availability
        const isAvailable = await publicClient.readContract({
            address: ETH_REGISTRAR_CONTROLLER,
            abi: ETHRegistrarControllerAbi,
            functionName: "available",
            args: [ensLabel],
        });
        if (!isAvailable) {
            console.error(`  ERROR: "${fullDomain}" is not available for registration`);
            process.exit(1);
        }
        console.log(`  "${fullDomain}" is available`);
        // Get rent price
        const price = (await publicClient.readContract({
            address: ETH_REGISTRAR_CONTROLLER,
            abi: ETHRegistrarControllerAbi,
            functionName: "rentPrice",
            args: [ensLabel, registrationDuration],
        }));
        const totalPrice = price.base + price.premium;
        const priceWithBuffer = (totalPrice * 120n) / 100n; // 20% buffer
        console.log(`  Rent price: ${formatEther(totalPrice)} ETH (for ${Number(registrationDuration) / 86400} days)`);
        // Get min commitment age
        const minCommitmentAge = (await publicClient.readContract({
            address: ETH_REGISTRAR_CONTROLLER,
            abi: ETHRegistrarControllerAbi,
            functionName: "minCommitmentAge",
        }));
        console.log(`  Min commitment age: ${minCommitmentAge}s`);
        // Generate random secret
        const secret = `0x${randomBytes(32).toString("hex")}`;
        // Step 1: Make commitment
        console.log("\n  Step 1/3: Submitting commitment...");
        const commitment = await publicClient.readContract({
            address: ETH_REGISTRAR_CONTROLLER,
            abi: ETHRegistrarControllerAbi,
            functionName: "makeCommitment",
            args: [
                ensLabel,
                deployerAccount.address,
                registrationDuration,
                secret,
                "0x0000000000000000000000000000000000000000", // no resolver in registration (set later via registry)
                [],
                false,
                0,
            ],
        });
        const commitHash = await walletClient.writeContract({
            address: ETH_REGISTRAR_CONTROLLER,
            abi: ETHRegistrarControllerAbi,
            functionName: "commit",
            args: [commitment],
        });
        await publicClient.waitForTransactionReceipt({ hash: commitHash });
        console.log(`  Commitment submitted: ${commitHash}`);
        // Step 2: Wait for min commitment age
        const waitTime = Number(minCommitmentAge) + 5; // +5s buffer
        console.log(`\n  Step 2/3: Waiting ${waitTime}s for commitment to mature...`);
        for (let i = waitTime; i > 0; i -= 10) {
            console.log(`    ${i}s remaining...`);
            await sleep(Math.min(10000, i * 1000));
        }
        // Step 3: Register
        console.log(`\n  Step 3/3: Registering ${fullDomain}...`);
        const registerHash = await walletClient.writeContract({
            address: ETH_REGISTRAR_CONTROLLER,
            abi: ETHRegistrarControllerAbi,
            functionName: "register",
            args: [
                ensLabel,
                deployerAccount.address,
                registrationDuration,
                secret,
                "0x0000000000000000000000000000000000000000",
                [],
                false,
                0,
            ],
            value: priceWithBuffer,
        });
        await publicClient.waitForTransactionReceipt({ hash: registerHash });
        console.log(`  Registered: ${fullDomain}`);
        console.log(`  Tx: ${registerHash}`);
    }
    // ── Phase 5: Set up subdomain + resolver ──────────────────────────────────
    header("Phase 5: Configure ENS Name Hierarchy");
    // The ETHRegistrarController wraps names in the NameWrapper on Sepolia.
    // We need to check if the NameWrapper owns the name in the registry,
    // and if so, use the NameWrapper to create subdomains.
    // For simplicity, first check if we can setSubnodeOwner directly on the registry.
    const parentNode = namehash(fullDomain);
    const subLabel = labelhash(ensSubdomain);
    // Check current owner in registry
    const registryOwner = (await publicClient.readContract({
        address: CANONICAL_ENS_ADDRESS,
        abi: ENSRegistryAbi,
        functionName: "owner",
        args: [parentNode],
    }));
    console.log(`  Registry owner of ${fullDomain}: ${registryOwner}`);
    // If the NameWrapper owns it, we need to use the NameWrapper to set subnodes
    // The Sepolia NameWrapper address
    const NAME_WRAPPER = "0x0635513f179D50A207757E05759CbD106d7dFcE8";
    if (registryOwner.toLowerCase() === NAME_WRAPPER.toLowerCase()) {
        console.log(`  Name is wrapped — using NameWrapper for subdomain`);
        // Minimal NameWrapper ABI for setSubnodeOwner
        const NameWrapperAbi = [
            {
                name: "setSubnodeOwner",
                type: "function",
                inputs: [
                    { name: "parentNode", type: "bytes32" },
                    { name: "label", type: "string" },
                    { name: "owner", type: "address" },
                    { name: "fuses", type: "uint32" },
                    { name: "expiry", type: "uint64" },
                ],
                outputs: [{ name: "node", type: "bytes32" }],
                stateMutability: "nonpayable",
            },
            {
                name: "setResolver",
                type: "function",
                inputs: [
                    { name: "node", type: "bytes32" },
                    { name: "resolver", type: "address" },
                ],
                outputs: [],
                stateMutability: "nonpayable",
            },
        ];
        // Create subdomain via NameWrapper
        console.log(`  Creating ${resolverDomain}...`);
        const subdomainHash = await walletClient.writeContract({
            address: NAME_WRAPPER,
            abi: NameWrapperAbi,
            functionName: "setSubnodeOwner",
            args: [
                parentNode,
                ensSubdomain,
                deployerAccount.address,
                0, // no fuses
                BigInt(Math.floor(Date.now() / 1000) + Number(registrationDuration)),
            ],
        });
        await publicClient.waitForTransactionReceipt({ hash: subdomainHash });
        console.log(`  Subdomain created: ${resolverDomain}`);
        // Set resolver via NameWrapper
        const resolverDomainNode = namehash(resolverDomain);
        console.log(`  Setting resolver on ${resolverDomain}...`);
        const setResolverHash = await walletClient.writeContract({
            address: NAME_WRAPPER,
            abi: NameWrapperAbi,
            functionName: "setResolver",
            args: [resolverDomainNode, resolverAddress],
        });
        await publicClient.waitForTransactionReceipt({ hash: setResolverHash });
    }
    else {
        // Direct registry control
        console.log(`  Creating ${resolverDomain} via registry...`);
        const subdomainHash = await walletClient.writeContract({
            address: CANONICAL_ENS_ADDRESS,
            abi: ENSRegistryAbi,
            functionName: "setSubnodeOwner",
            args: [parentNode, subLabel, deployerAccount.address],
            account: deployerAccount,
            chain: sepolia,
        });
        await publicClient.waitForTransactionReceipt({ hash: subdomainHash });
        console.log(`  Subdomain created: ${resolverDomain}`);
        const resolverDomainNode = namehash(resolverDomain);
        console.log(`  Setting resolver on ${resolverDomain}...`);
        const setResolverHash = await walletClient.writeContract({
            address: CANONICAL_ENS_ADDRESS,
            abi: ENSRegistryAbi,
            functionName: "setResolver",
            args: [resolverDomainNode, resolverAddress],
            account: deployerAccount,
            chain: sepolia,
        });
        await publicClient.waitForTransactionReceipt({ hash: setResolverHash });
    }
    // Verify resolver is set
    const resolverDomainNode = namehash(resolverDomain);
    const resolverResult = (await publicClient.readContract({
        address: CANONICAL_ENS_ADDRESS,
        abi: ENSRegistryAbi,
        functionName: "resolver",
        args: [resolverDomainNode],
    }));
    if (resolverResult.toLowerCase() !== resolverAddress.toLowerCase()) {
        // If NameWrapper is involved, the resolver might be set on the wrapper level
        // Check if it's at least non-zero
        if (resolverResult === "0x0000000000000000000000000000000000000000") {
            console.error(`  WARNING: Resolver not set on registry level. May be set via NameWrapper.`);
        }
        else {
            console.error(`  WARNING: Resolver mismatch. Expected: ${resolverAddress}, Got: ${resolverResult}`);
        }
    }
    else {
        console.log(`  Resolver verified on ${resolverDomain}: ${resolverAddress}`);
    }
    // ── Phase 6: Save deployment ──────────────────────────────────────────────
    header("Phase 6: Save Deployment");
    const output = {
        network: "sepolia",
        chainId: 11155111,
        deployer: deployerAccount.address,
        timestamp: new Date().toISOString(),
        contracts: {
            resolver: resolverAddress,
            mockERC20: l1Addresses.token,
            tokenPortal: l1Addresses.portal,
            stealthDepositFactory: l1Addresses.factory,
        },
        ens: {
            domain: fullDomain,
            resolverDomain,
            resolverAddress,
        },
        gateway: {
            signerAddress: signerAccount.address,
            url: gatewayUrl,
        },
    };
    const outputPath = join(__dirname, "sepolia-ens-deployment.json");
    writeFileSync(outputPath, JSON.stringify(output, null, 2) + "\n");
    console.log(`  Written to: ${outputPath}`);
    // ── Summary ───────────────────────────────────────────────────────────────
    console.log("\n");
    console.log("============================================");
    console.log("  Sepolia ENS Deployment Complete");
    console.log("============================================");
    console.log("");
    console.log("Contracts:");
    console.log(`  ObsidionStealthResolver: ${resolverAddress}`);
    console.log("");
    console.log("ENS:");
    console.log(`  Domain:    ${fullDomain}`);
    console.log(`  Resolver:  ${resolverDomain} → ${resolverAddress}`);
    console.log(`  Wildcard:  *.${resolverDomain} resolved via CCIP-Read`);
    console.log("");
    console.log("Gateway:");
    console.log(`  Signer:    ${signerAccount.address}`);
    console.log(`  URL:       ${gatewayUrl}`);
    console.log("");
    console.log("L1 Bridge:");
    console.log(`  MockERC20:             ${l1Addresses.token}`);
    console.log(`  ObsidionTokenPortal:   ${l1Addresses.portal}`);
    console.log(`  StealthDepositFactory: ${l1Addresses.factory}`);
    console.log("");
    console.log(`Etherscan: https://sepolia.etherscan.io/address/${resolverAddress}`);
    console.log("");
}
main().catch((error) => {
    console.error("\nDeployment failed:", error);
    process.exit(1);
});
//# sourceMappingURL=deploy-sepolia.js.map