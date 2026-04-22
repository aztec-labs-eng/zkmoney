#!/usr/bin/env tsx
/**
 * Local ENS Setup Script
 *
 * Deploys ENS infrastructure on a local anvil instance for browser wallet
 * integration testing. Resolver-only — no Aztec sandbox or L2 claim flow needed.
 *
 * Usage:
 *   1. Start anvil: `anvil`
 *   2. Build contracts: `cd packages/l1-bridge && forge build`
 *   3. Run: `pnpm local:ens`
 *
 * Environment variables (all optional):
 *   L1_RPC_URL          — anvil RPC URL (default: http://localhost:8545)
 *   GATEWAY_PORT        — gateway server port (default: 5030)
 */
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
// Local utilities
import { deployEnsRegistryAtCanonical, setupNameHierarchy } from "./ens-utils.js";
// L1 bridge imports
import { deployBridgeContracts, loadArtifact, deriveStealthKeys, extractViewingKeyNode, } from "../../../../l1-bridge/src/index.js";
import { bigIntToBytes32 } from "../../../../l1-bridge/src/utils.js";
// ENS gateway imports
import { createApp } from "../../app.js";
import { signRegistration } from "../../src/utils/register.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
function findRepoRoot(startDir) {
    let currentDir = startDir;
    while (true) {
        if (existsSync(join(currentDir, "pnpm-workspace.yaml"))) {
            return currentDir;
        }
        const parentDir = dirname(currentDir);
        if (parentDir === currentDir) {
            throw new Error("Could not locate repo root (pnpm-workspace.yaml not found)");
        }
        currentDir = parentDir;
    }
}
// ── Anvil well-known accounts ────────────────────────────────────────────────
/** Anvil account #0 — deployer and root ENS owner */
const DEPLOYER_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
/** Anvil account #2 — CCIP-Read gateway signer */
const GATEWAY_SIGNER_PRIVATE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
// ── Configuration ────────────────────────────────────────────────────────────
const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545";
const L1_CHAIN_ID = 31337n;
const GATEWAY_PORT = parseInt(process.env.GATEWAY_PORT ?? "5030", 10);
// Deterministic Alice secret — fixed for reproducible local testing
const ALICE_SECRET = BigInt("0x" + "ab".repeat(32));
// Dummy L2 address — just needs to be a valid 32-byte field element
const ALICE_L2_ADDRESS = ("0x" + "01".repeat(32));
// ── Helpers ──────────────────────────────────────────────────────────────────
function header(title) {
    console.log("\n" + "=".repeat(60));
    console.log(`  ${title}`);
    console.log("=".repeat(60));
}
// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
    console.log("\n" + "=".repeat(60));
    console.log("  Local ENS Setup for Browser Wallet Testing");
    console.log("=".repeat(60));
    // ── Phase 0: Prerequisites ────────────────────────────────────────────────
    header("Phase 0: Prerequisites Check");
    // Check anvil is running
    const publicClient = createPublicClient({
        chain: foundry,
        transport: http(L1_RPC_URL),
    });
    try {
        const chainId = await publicClient.getChainId();
        console.log(`  Anvil running at ${L1_RPC_URL} (chain ID: ${chainId})`);
    }
    catch {
        console.error(`\n  ERROR: Anvil not running at ${L1_RPC_URL}`);
        console.error("  Start it with: anvil\n");
        process.exit(1);
    }
    // Check forge artifacts exist
    const repoRoot = findRepoRoot(__dirname);
    const artifactsDir = join(repoRoot, "packages", "l1-bridge", "out");
    const ensRegistryArtifact = join(artifactsDir, "ENSRegistry.sol", "ENSRegistry.json");
    if (!existsSync(ensRegistryArtifact)) {
        console.error(`\n  ERROR: ENSRegistry artifact not found at:`);
        console.error(`  ${ensRegistryArtifact}`);
        console.error("  Build contracts first: cd packages/l1-bridge && forge build\n");
        process.exit(1);
    }
    console.log("  Forge artifacts found");
    // Create wallet clients
    const deployerAccount = privateKeyToAccount(DEPLOYER_PRIVATE_KEY);
    const deployerWallet = createWalletClient({
        account: deployerAccount,
        chain: foundry,
        transport: http(L1_RPC_URL),
    });
    // ── Phase 1: Deploy ENS Registry ────────────────────────────────────────────
    header("Phase 1: Deploy ENS Registry at Canonical Address");
    const ensRegistryAddress = await deployEnsRegistryAtCanonical(deployerWallet, publicClient);
    // ── Phase 2: (deferred until after resolver deployment) ───────────────────
    // ── Phase 3: Deploy L1 Contracts ──────────────────────────────────────────
    header("Phase 3: Deploy L1 Contracts");
    // deployBridgeContracts needs a registryAddress — we pass a dummy since
    // we won't initialize the portal (no Aztec needed for resolver-only mode)
    const dummyRegistryAddress = "0x0000000000000000000000000000000000000001";
    const l1Deployment = await deployBridgeContracts(deployerWallet, publicClient, dummyRegistryAddress);
    const tokenAddress = l1Deployment.testToken;
    const portalAddress = l1Deployment.tokenPortal;
    const factoryAddress = l1Deployment.stealthDepositFactory;
    console.log(`  MockERC20:             ${tokenAddress}`);
    console.log(`  ObsidionTokenPortal:   ${portalAddress} (not initialized — resolver-only)`);
    console.log(`  StealthDepositFactory: ${factoryAddress}`);
    // ── Phase 4: Deploy Resolver ──────────────────────────────────────────────
    header("Phase 4: Deploy ObsidionStealthResolver");
    const signerAccount = privateKeyToAccount(GATEWAY_SIGNER_PRIVATE_KEY);
    const gatewayUrl = `http://localhost:${GATEWAY_PORT}/{sender}/{data}`;
    const resolverArtifact = loadArtifact("ObsidionStealthResolver");
    const resolverHash = await deployerWallet.deployContract({
        abi: resolverArtifact.abi,
        bytecode: resolverArtifact.bytecode,
        args: [signerAccount.address, [gatewayUrl], 300n],
    });
    const resolverReceipt = await publicClient.waitForTransactionReceipt({ hash: resolverHash });
    const resolverAddress = resolverReceipt.contractAddress;
    console.log(`  Resolver:  ${resolverAddress}`);
    console.log(`  Signer:    ${signerAccount.address}`);
    console.log(`  Gateway:   ${gatewayUrl}`);
    // ── Phase 2 (continued): Name Hierarchy ──────────────────────────────────
    header("Phase 2: Name Hierarchy Setup");
    await setupNameHierarchy(deployerWallet, publicClient, resolverAddress);
    // ── Phase 5: Start ENS Gateway ────────────────────────────────────────────
    header("Phase 5: Start ENS Gateway");
    const gatewayConfig = {
        signerPrivateKey: GATEWAY_SIGNER_PRIVATE_KEY,
        l1RpcUrl: L1_RPC_URL,
        l1ChainId: L1_CHAIN_ID,
        rollupId: L1_CHAIN_ID.toString(),
        factoryAddress,
        portalAddress,
        tokenAddress,
        relayerUrl: "http://localhost:0", // no relayer in resolver-only mode
        port: GATEWAY_PORT,
        responseTtl: 300,
        sweepPollInterval: 999_999_999, // disabled — no relayer
        sweepStaleAfterMs: 999_999_999,
        sweepReconcileInterval: 999_999_999,
        resolverAddress,
        APP_ATTEST_ENABLED: false,
        IS_TEST_MODE: false,
        TAG_RESOLVER_ONLY: false,
    };
    const { app, signingService, shutdown } = createApp(gatewayConfig);
    const gatewayServer = await new Promise((resolve) => {
        const server = app.listen(GATEWAY_PORT, () => {
            console.log(`  Gateway listening at http://localhost:${GATEWAY_PORT}`);
            console.log(`  Signer address: ${signingService.signerAddress}`);
            resolve(server);
        });
    });
    // ── Phase 6: Register Test User ───────────────────────────────────────────
    header("Phase 6: Register Test User (alice)");
    const aliceKeys = deriveStealthKeys(ALICE_SECRET);
    const viewingKeyNode = extractViewingKeyNode(aliceKeys.viewingPrivateKey);
    const aliceViewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey;
    // Sign the registration
    const registrationSignature = signRegistration("alice", aliceKeys.spendingPublicKey, ALICE_L2_ADDRESS, aliceViewingKeyNodeXpriv, bigIntToBytes32(aliceKeys.spendingPrivateKey));
    // POST to the gateway's /register endpoint
    const registerRes = await fetch(`http://localhost:${GATEWAY_PORT}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            username: "alice",
            spendingPublicKey: aliceKeys.spendingPublicKey,
            l2Address: ALICE_L2_ADDRESS,
            viewingKeyNodeXpriv: aliceViewingKeyNodeXpriv,
            signature: registrationSignature,
            taggingPublicKey: "0x" + "00".repeat(32), // dummy — local testing only
            rollupId: L1_CHAIN_ID.toString(),
        }),
    });
    if (!registerRes.ok) {
        const errorText = await registerRes.text();
        throw new Error(`Registration failed (${registerRes.status}): ${errorText}`);
    }
    const regData = await registerRes.json();
    console.log(`  Registered: alice.zk.money`);
    console.log(`  Spending public key: ${aliceKeys.spendingPublicKey}`);
    // ── Phase 7: Output Configuration & Stay Running ──────────────────────────
    console.log("\n");
    console.log("============================================");
    console.log("  Local ENS Infrastructure Ready");
    console.log("============================================");
    console.log("");
    console.log("Network (add to MetaMask):");
    console.log(`  RPC URL:     ${L1_RPC_URL}`);
    console.log(`  Chain ID:    ${L1_CHAIN_ID}`);
    console.log("");
    console.log(`ENS Registry:  ${ensRegistryAddress}`);
    console.log(`Resolver:      ${resolverAddress}`);
    console.log(`Signer:        ${signerAccount.address}`);
    console.log("");
    console.log("L1 Contracts:");
    console.log(`  MockERC20:             ${tokenAddress}`);
    console.log(`  StealthDepositFactory: ${factoryAddress}`);
    console.log(`  ObsidionTokenPortal:   ${portalAddress}`);
    console.log("");
    console.log(`ENS Gateway:   http://localhost:${GATEWAY_PORT}`);
    console.log("");
    console.log(`Registered:    alice.zk.money`);
    console.log("");
    console.log("Test with curl:");
    console.log(`  curl http://localhost:${GATEWAY_PORT}/health`);
    console.log("");
    console.log("Press Ctrl+C to stop.");
    console.log("");
    // Keep the process alive
    process.on("SIGINT", async () => {
        console.log("\n\nShutting down...");
        await shutdown();
        gatewayServer.close();
        console.log("Done.");
        process.exit(0);
    });
    process.on("SIGTERM", async () => {
        await shutdown();
        gatewayServer.close();
        process.exit(0);
    });
}
main().catch((error) => {
    console.error("\nFailed to set up local ENS:", error);
    process.exit(1);
});
//# sourceMappingURL=setup-local-ens.js.map