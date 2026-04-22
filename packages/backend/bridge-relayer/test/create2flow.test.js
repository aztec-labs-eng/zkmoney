/**
 * E2E Test: CREATE2 Stealth ENS Flow
 *
 * Exercises the full ENS stealth deposit flow end-to-end:
 *
 *   Alice registers `alice.zk.money` → Bob resolves it via CCIP-Read →
 *   gets stealth CREATE2 deposit address → funds it → relayer sweeps +
 *   claims on L2 → Alice's L2 account receives the tokens.
 *
 * Prerequisites:
 *   aztec start --local-network
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createPublicClient, createWalletClient, http, decodeAbiParameters, getAddress, } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { Fr } from "@aztec/aztec.js/fields";
import { AztecAddress, CompleteAddress } from "@aztec/aztec.js/addresses";
import { createAztecNodeClient } from "@aztec/aztec.js/node";
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee";
import { getInitialTestAccountsData } from "@aztec/accounts/testing";
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC";
import { deriveKeys } from "@aztec/aztec.js/keys";
import { computeAddress } from "@aztec/stdlib/keys";
import { deployTestToken } from "../../../sdk/test/utils/helper.js";
import { deployBridgeContracts, initializePortal, mintTestTokens, loadArtifact, deriveStealthKeys, deriveRefundBaseKeys, extractViewingKeyNode, computeSalt, computeDepositAddress, loadStealthDepositBytecode, ObsidionStealthResolverAbi, } from "@obsidion/l1-bridge";
import { getSponsoredFPCInstance, ContractService, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION, Network, } from "@obsidion/sdk";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import { BridgeService } from "../src/BridgeService.js";
import { createApp } from "../app.js";
import { RelayerState } from "../src/RelayerState.js";
import { JobQueue } from "../src/JobQueue.js";
import { createApp as createGatewayApp } from "../../ens-gateway/app.js";
import { buildCcipCallData, dnsEncodeName } from "../../ens-gateway/src/utils/dnsName.js";
// -- Constants ---------------------------------------------------------------
const RELAYER_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const FUNDER_PRIVATE_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
// Anvil account #2 — used as the CCIP-Read gateway signer
const GATEWAY_SIGNER_PRIVATE_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const L1_RPC_URL = "http://localhost:8545";
const AZTEC_NODE_URL = "http://localhost:8080";
const L1_CHAIN_ID = 31337n;
const DEPOSIT_AMOUNT = 100n * 10n ** 6n;
// -- Helpers -----------------------------------------------------------------
async function pollJob(baseUrl, path, timeoutMs = 300_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const res = await fetch(`${baseUrl}/${path}`);
        const data = (await res.json());
        if (data.status === "done")
            return data;
        if (data.status === "failed")
            throw new Error(`Job failed: ${data.error}`);
        await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`Timed out polling ${path}`);
}
async function isAnvilRunning() {
    try {
        const client = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) });
        await client.getChainId();
        return true;
    }
    catch {
        return false;
    }
}
async function isAztecRunning() {
    try {
        const node = createAztecNodeClient(AZTEC_NODE_URL);
        await node.getNodeInfo();
        return true;
    }
    catch {
        return false;
    }
}
// -- Test suite --------------------------------------------------------------
describe("E2E: CREATE2 stealth ENS flow", () => {
    let infraAvailable = false;
    // L1 clients
    let publicClient;
    let relayerWallet;
    let funderWallet;
    // Aztec infra
    let aztecNode;
    let obsidionWallet;
    let adminAccount;
    let sponsoredFeePaymentMethod;
    let contractService;
    // L1 addresses
    let portalAddress;
    let l1TokenAddress;
    let registryAddress;
    let factoryAddress;
    let resolverAddress;
    // L2 addresses / contracts
    let l2TokenAddress;
    let l2BridgeAddress;
    let l2Token;
    // Services
    let bridgeService;
    // Alice stealth identity
    const aliceSecret = Fr.random();
    let aliceStealthKeys;
    let aliceViewingKeyNodeXpriv;
    let aliceL2Address;
    // HTTP servers
    let relayerServer;
    let relayerBaseUrl;
    let gatewayServer;
    let gatewayBaseUrl;
    let sweepPoller;
    let stealthStore;
    let relayerStore;
    // Deposit address resolved via CCIP-Read
    let depositAddress;
    let stealthRecord;
    afterAll(async () => {
        if (sweepPoller)
            sweepPoller.stop();
        await new Promise((resolve, reject) => {
            if (!gatewayServer)
                return resolve();
            gatewayServer.close((err) => (err ? reject(err) : resolve()));
        });
        await new Promise((resolve, reject) => {
            if (!relayerServer)
                return resolve();
            relayerServer.close((err) => (err ? reject(err) : resolve()));
        });
        // Store cleanup handled by gateway teardown
    });
    beforeAll(async () => {
        const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()]);
        if (!anvilRunning || !aztecRunning) {
            console.log("\n  Infrastructure not available.");
            console.log("   Start with: aztec start --local-network\n");
            return;
        }
        infraAvailable = true;
        console.log("\n" + "=".repeat(60));
        console.log("INITIALIZING CREATE2 STEALTH ENS FLOW TEST");
        console.log("=".repeat(60));
        // Clear stores from previous runs — handled by gateway initialization
        // -- L1 clients -----------------------------------------------------------
        publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) });
        relayerWallet = createWalletClient({
            account: privateKeyToAccount(RELAYER_PRIVATE_KEY),
            chain: foundry,
            transport: http(L1_RPC_URL),
        });
        funderWallet = createWalletClient({
            account: privateKeyToAccount(FUNDER_PRIVATE_KEY),
            chain: foundry,
            transport: http(L1_RPC_URL),
        });
        // -- Aztec wallet ---------------------------------------------------------
        aztecNode = createAztecNodeClient(AZTEC_NODE_URL);
        const nodeInfo = await aztecNode.getNodeInfo();
        registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString();
        const rollupId = nodeInfo.l1ContractAddresses.rollupAddress.toString();
        console.log(`   Aztec registry: ${registryAddress}`);
        console.log(`   Rollup ID: ${rollupId}`);
        obsidionWallet = await ObsidionWalletBackend.create(aztecNode, {
            dataDirectory: `pxe-create2-test-${Date.now()}`,
        });
        const sponsoredFPCInstance = await getSponsoredFPCInstance();
        await obsidionWallet.pxe.registerContract({
            instance: sponsoredFPCInstance,
            artifact: SponsoredFPCContractArtifact,
        });
        sponsoredFeePaymentMethod = new SponsoredFeePaymentMethod(sponsoredFPCInstance.address);
        const accountsData = await getInitialTestAccountsData();
        const deployerData = accountsData[0];
        const { account } = await obsidionWallet.createAdminAccount(deployerData.secret, deployerData.salt, undefined, sponsoredFeePaymentMethod);
        adminAccount = account;
        console.log(`   Admin account: ${adminAccount.getAddress().toString()}`);
        // -- ContractService ------------------------------------------------------
        const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX);
        contractService = ContractService.getInstance(storage, aztecNode, obsidionWallet.pxe, Network.SANDBOX, {
            useHardcodedArtifact: true,
            useLocalArtifactForToken: true,
        });
        // -- Deploy L1 contracts --------------------------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("DEPLOYING L1 CONTRACTS");
        console.log("=".repeat(60));
        const l1Deployment = await deployBridgeContracts(relayerWallet, publicClient, registryAddress);
        portalAddress = l1Deployment.tokenPortal;
        l1TokenAddress = l1Deployment.testToken;
        factoryAddress = l1Deployment.stealthDepositFactory;
        console.log(`   TokenPortal: ${portalAddress}`);
        console.log(`   TestERC20: ${l1TokenAddress}`);
        console.log(`   StealthDepositFactory: ${factoryAddress}`);
        // -- Deploy L2 Bridge (token=ZERO initially) ------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("DEPLOYING L2 BRIDGE");
        console.log("=".repeat(60));
        const l2BridgePlaceholder = AztecAddress.ZERO;
        const bridgeServiceConfig = {
            l1Config: {
                l1RpcUrl: L1_RPC_URL,
                chainId: L1_CHAIN_ID,
                portalAddress,
                tokenAddress: l1TokenAddress,
                l2BridgeAddress: l2BridgePlaceholder,
                factoryAddress,
            },
            relayerPrivateKey: RELAYER_PRIVATE_KEY,
            l1Chain: foundry,
            l1ChainId: L1_CHAIN_ID,
            l2TimeoutSeconds: 300,
            network: Network.SANDBOX,
        };
        bridgeService = new BridgeService(bridgeServiceConfig, obsidionWallet, adminAccount);
        const l2Bridge = await bridgeService.deployL2Bridge({ tokenAddress: AztecAddress.ZERO, portalAddress }, { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } });
        l2BridgeAddress = l2Bridge.address;
        console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`);
        // -- Deploy L2 Token ------------------------------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("DEPLOYING L2 TOKEN");
        console.log("=".repeat(60));
        const tokenDeploy = await deployTestToken(
        //@ts-ignore
        obsidionWallet, adminAccount.getAddress(), l2BridgeAddress, adminAccount.getAddress(), 0n, undefined, "BridgeTestToken", "BTT", 6n, {
            from: adminAccount.getAddress(),
            fee: { paymentMethod: sponsoredFeePaymentMethod },
        });
        l2TokenAddress = tokenDeploy.contract.address;
        l2Token = tokenDeploy.contract;
        console.log(`   L2 Token: ${l2TokenAddress.toString()}`);
        // -- Set token on bridge + initialize L1 portal ---------------------------
        console.log("\n" + "=".repeat(60));
        console.log("SETTING TOKEN ON BRIDGE & INITIALIZING L1 PORTAL");
        console.log("=".repeat(60));
        await bridgeService.setToken(l2TokenAddress, {
            from: adminAccount.getAddress(),
            fee: { paymentMethod: sponsoredFeePaymentMethod },
        });
        await initializePortal(relayerWallet, publicClient, portalAddress, registryAddress, l1TokenAddress, l2BridgeAddress);
        // -- Alice's stealth identity ---------------------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("SETTING UP ALICE'S STEALTH IDENTITY");
        console.log("=".repeat(60));
        aliceStealthKeys = deriveStealthKeys(aliceSecret.toBigInt());
        const aliceRefundKeys = deriveRefundBaseKeys(aliceSecret.toBigInt());
        const viewingKeyNode = extractViewingKeyNode(aliceStealthKeys.viewingPrivateKey);
        aliceViewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey;
        // Derive Alice's L2 Aztec address
        const aliceKeys = await deriveKeys(aliceSecret);
        const partialAddress = Fr.random(); // Partial address for the "account contract"
        aliceL2Address = await computeAddress(aliceKeys.publicKeys, partialAddress);
        // Register Alice as a recipient on the PXE so balance_of_private works
        const aliceCompleteAddress = await CompleteAddress.create(aliceL2Address, aliceKeys.publicKeys, partialAddress);
        await obsidionWallet.pxe.registerAccount(aliceSecret, aliceCompleteAddress.partialAddress);
        console.log(`   Alice spending pub: ${aliceStealthKeys.spendingPublicKey}`);
        console.log(`   Alice L2 address: ${aliceL2Address.toString()}`);
        // -- Deploy ObsidionStealthResolver on L1 ---------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("DEPLOYING STEALTH RESOLVER");
        console.log("=".repeat(60));
        // Start gateway on random port first to know the URL for the resolver
        const tempServer = await new Promise((resolve) => {
            const { createServer } = require("http");
            const s = createServer();
            s.listen(0, () => resolve(s));
        });
        const gatewayPort = tempServer.address().port;
        tempServer.close();
        const signerAccount = privateKeyToAccount(GATEWAY_SIGNER_PRIVATE_KEY);
        const resolverArtifact = loadArtifact("ObsidionStealthResolver");
        const resolverHash = await relayerWallet.deployContract({
            abi: resolverArtifact.abi,
            bytecode: resolverArtifact.bytecode,
            args: [signerAccount.address, [`http://localhost:${gatewayPort}/ccip/{sender}/{data}`], 300n],
        });
        const resolverReceipt = await publicClient.waitForTransactionReceipt({ hash: resolverHash });
        resolverAddress = resolverReceipt.contractAddress;
        console.log(`   Resolver: ${resolverAddress}`);
        console.log(`   Signer: ${signerAccount.address}`);
        // -- Start ENS gateway ----------------------------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("STARTING ENS GATEWAY");
        console.log("=".repeat(60));
        const gatewayConfig = {
            signerPrivateKey: GATEWAY_SIGNER_PRIVATE_KEY,
            l1RpcUrl: L1_RPC_URL,
            l1ChainId: L1_CHAIN_ID,
            rollupId,
            factoryAddress,
            portalAddress,
            tokenAddress: l1TokenAddress,
            relayerUrl: "http://localhost:0", // will be set after relayer starts
            port: gatewayPort,
            responseTtl: 300,
            sweepPollInterval: 999_999_999, // disabled — we trigger manually
            sweepStaleAfterMs: 999_999_999, // disabled in tests
            sweepReconcileInterval: 999_999_999, // disabled in tests
            resolverAddress,
            APP_ATTEST_ENABLED: false,
            IS_TEST_MODE: true,
            TAG_RESOLVER_ONLY: false,
        };
        const gatewayResult = createGatewayApp(gatewayConfig);
        sweepPoller = gatewayResult.sweepPoller;
        stealthStore = gatewayResult.stealthStore;
        await new Promise((resolve) => {
            gatewayServer = gatewayResult.app.listen(gatewayPort, () => {
                gatewayBaseUrl = `http://localhost:${gatewayPort}`;
                console.log(`   ENS gateway listening at ${gatewayBaseUrl}`);
                resolve();
            });
        });
        // -- Start bridge relayer -------------------------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("STARTING BRIDGE RELAYER");
        console.log("=".repeat(60));
        relayerStore = new RelayerState();
        const sweepQueue = new JobQueue(1, relayerStore);
        const withdrawQueue = new JobQueue(50, relayerStore);
        const relayerApp = createApp(bridgeService, relayerStore, sweepQueue, withdrawQueue, sponsoredFeePaymentMethod);
        await new Promise((resolve) => {
            relayerServer = relayerApp.listen(0, () => {
                const addr = relayerServer.address();
                relayerBaseUrl = `http://localhost:${addr.port}`;
                console.log(`   Bridge relayer listening at ${relayerBaseUrl}`);
                resolve();
            });
        });
        // -- Register Alice via POST /register-tag --------------------------------
        console.log("\n" + "=".repeat(60));
        console.log("REGISTERING ALICE");
        console.log("=".repeat(60));
        // In IS_TEST_MODE, Schnorr signature verification is skipped — use a dummy.
        // taggingPublicKey is derived from Alice's secret via the tag auth domain
        // separator, but in test mode any valid-looking hex string works.
        const dummyTaggingPublicKey = "0x" + "aa".repeat(33);
        const dummySignature = "0x" + "00".repeat(64);
        const dummyStealthSignature = "0x" + "00".repeat(65);
        const regRes = await fetch(`${gatewayBaseUrl}/register-tag`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                tag: "alice",
                l2Address: aliceL2Address.toString(),
                taggingPublicKey: dummyTaggingPublicKey,
                rollupId,
                signature: dummySignature,
                spendingPublicKey: aliceStealthKeys.spendingPublicKey,
                viewingKeyNodeXpriv: aliceViewingKeyNodeXpriv,
                refundBasePublicKey: aliceRefundKeys.refundBasePublicKey,
                stealthSignature: dummyStealthSignature,
            }),
        });
        const regData = await regRes.json();
        console.log(`   Registration: ${regRes.status}`, regData);
        expect(regRes.status).toBeLessThan(300);
        console.log("\n" + "=".repeat(60));
        console.log("INITIALIZATION COMPLETE");
        console.log("=".repeat(60) + "\n");
    }, 300_000);
    // -- Test 1: CCIP-Read resolve → deposit address ----------------------------
    it("should resolve alice.zk.money via CCIP-Read and return correct deposit address", async () => {
        if (!infraAvailable)
            return;
        console.log("\n CCIP-Read resolve");
        // Step a: Build DNS-encoded name and callData
        const callData = buildCcipCallData("alice");
        // Step b: Call resolver's resolve() — should revert with OffchainLookup.
        // Viem wraps the revert as a ContractFunctionExecutionError with an
        // OffchainLookupError cause. We just need to verify the revert happened.
        try {
            await publicClient.readContract({
                address: resolverAddress,
                abi: ObsidionStealthResolverAbi,
                functionName: "resolve",
                args: [dnsEncodeName("alice.zk.money"), "0x3b3b57de" + "00".repeat(32)],
            });
            // If we get here, the contract didn't revert — fail the test
            expect.fail("Expected OffchainLookup revert but call succeeded");
        }
        catch (err) {
            const isOffchainLookup = err.cause?.name === "OffchainLookupError" ||
                err.walk?.()?.data?.errorName === "OffchainLookup" ||
                String(err.message ?? "").includes("OffchainLookup") ||
                String(err.message ?? "").includes("HTTP request failed");
            expect(isOffchainLookup).toBe(true);
            console.log("   OffchainLookup revert received");
        }
        // Step c: Call the gateway GET /ccip/{resolverAddress}/{callData}
        const gatewayUrl = `${gatewayBaseUrl}/ccip/${resolverAddress}/${callData}`;
        console.log(`   Gateway URL: ${gatewayUrl.slice(0, 120)}...`);
        const gatewayRes = await fetch(gatewayUrl);
        if (gatewayRes.status !== 200) {
            const body = await gatewayRes.text();
            console.log(`   Gateway error (${gatewayRes.status}): ${body.slice(0, 500)}`);
        }
        expect(gatewayRes.status).toBe(200);
        const gatewayData = (await gatewayRes.json());
        console.log(`   Gateway response received`);
        // Step d: Call resolver's resolveWithProof
        const resolvedResult = await publicClient.readContract({
            address: resolverAddress,
            abi: ObsidionStealthResolverAbi,
            functionName: "resolveWithProof",
            args: [gatewayData.data, callData],
        });
        console.log(`   resolveWithProof succeeded`);
        // Step e: Decode the result to get the deposit address
        const [resolvedAddress] = decodeAbiParameters([{ type: "address" }], resolvedResult);
        depositAddress = getAddress(resolvedAddress);
        console.log(`   Deposit address: ${depositAddress}`);
        // Step f: Verify it matches our local computeDepositAddress
        const pending = await stealthStore.getPendingAddresses();
        expect(pending.length).toBeGreaterThan(0);
        stealthRecord = await stealthStore.getAddress(depositAddress);
        expect(stealthRecord).not.toBeNull();
        const bytecode = loadStealthDepositBytecode();
        const salt = computeSalt(stealthRecord.recipientHash, stealthRecord.refundAddress, l1TokenAddress);
        const expectedAddress = computeDepositAddress(factoryAddress, salt, stealthRecord.recipientHash, stealthRecord.refundAddress, l1TokenAddress, portalAddress, bytecode);
        expect(getAddress(depositAddress)).toBe(getAddress(expectedAddress));
        console.log(`   Address verified against local computation`);
    }, 120_000);
    // -- Test 2: Fund → sweep → verify L2 balance ------------------------------
    it("should fund deposit address, sweep via relayer, and verify L2 balance", async () => {
        if (!infraAvailable)
            return;
        expect(depositAddress).toBeDefined();
        expect(stealthRecord).not.toBeNull();
        console.log("\n Fund → sweep → verify L2 balance");
        // Step a: Mint tokens to funder, transfer to deposit address
        const funderAddress = funderWallet.account.address;
        await mintTestTokens(funderWallet, publicClient, l1TokenAddress, funderAddress, DEPOSIT_AMOUNT);
        const transferHash = await funderWallet.writeContract({
            address: l1TokenAddress,
            abi: [
                {
                    name: "transfer",
                    type: "function",
                    inputs: [
                        { name: "to", type: "address" },
                        { name: "amount", type: "uint256" },
                    ],
                    outputs: [{ name: "", type: "bool" }],
                    stateMutability: "nonpayable",
                },
            ],
            functionName: "transfer",
            args: [depositAddress, DEPOSIT_AMOUNT],
        });
        await publicClient.waitForTransactionReceipt({ hash: transferHash });
        console.log(`   Transferred ${DEPOSIT_AMOUNT / 10n ** 6n} tokens to deposit address`);
        // Step b: Register bridge contracts on PXE
        await bridgeService.registerBridgeContracts();
        // Step c: POST /sweep to the relayer
        // sharedSecret comes from Postgres as a decimal string — convert to 0x-prefixed 32-byte hex
        const sharedSecretBigInt = BigInt(stealthRecord.sharedSecret);
        const sharedSecretHex = ("0x" +
            sharedSecretBigInt.toString(16).padStart(64, "0"));
        const sweepBody = {
            salt: stealthRecord.salt,
            recipientHash: stealthRecord.recipientHash,
            refundAddress: stealthRecord.refundAddress,
            recipient: stealthRecord.recipient,
            stealthTag: stealthRecord.stealthTag,
            sharedSecret: sharedSecretHex,
            nonce: stealthRecord.nonce,
        };
        console.log(`   Sweep body: salt=${sweepBody.salt.slice(0, 10)}... nonce=${sweepBody.nonce}`);
        // TODO: we have the sweeper polling for resolved addresses, in this case we should not have to call the resolver.
        const postRes = await fetch(`${relayerBaseUrl}/sweep`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(sweepBody),
        });
        if (postRes.status !== 200) {
            const errBody = await postRes.text();
            console.log(`   Sweep POST error (${postRes.status}): ${errBody}`);
        }
        expect(postRes.status).toBe(200);
        const postData = (await postRes.json());
        expect(postData.status).toBe("pending");
        expect(typeof postData.jobId).toBe("string");
        const jobId = postData.jobId;
        console.log(`   Sweep job ID: ${jobId} -- polling...`);
        // Step d: Poll /sweep/{jobId} until done
        const result = await pollJob(relayerBaseUrl, `sweep/${jobId}`, 300_000);
        console.log(`   Sweep result:`, result);
        expect(result.result.amount).toBe(DEPOSIT_AMOUNT.toString());
        // Step e: Verify Alice's L2 balance_of_private = DEPOSIT_AMOUNT
        const aliceBalance = await l2Token.methods
            .balance_of_private(aliceL2Address)
            .simulate({ from: aliceL2Address });
        expect(aliceBalance.result).toBe(DEPOSIT_AMOUNT);
        console.log(`   Alice L2 private balance: ${aliceBalance}`);
        // Step f: Verify the L1 deposit address has 0 balance
        const l1Balance = await bridgeService.getSweepManager().getDepositBalance(depositAddress);
        expect(l1Balance).toBe(0n);
        console.log(`   L1 deposit address balance: 0 (verified)`);
    }, 300_000);
});
//# sourceMappingURL=create2flow.test.js.map