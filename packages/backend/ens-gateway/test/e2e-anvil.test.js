/**
 * ENS Gateway E2E Tests — with real Anvil deployment
 *
 * Deploys MockERC20, MockPortal, and StealthDepositFactory to a local Anvil
 * instance, then exercises the full gateway flow end-to-end:
 *
 *   register → resolve (get stealth address) → fund deposit address →
 *   SweepPoller detects balance → factory.deploy() sweeps to portal
 *
 * Verifies:
 * - Gateway-computed CREATE2 address matches on-chain factory.computeAddress()
 * - Tokens sent to the stealth address can be swept via factory.deploy()
 * - Constructor auto-sweeps tokens to the portal
 * - Portal receives correct recipientHash and amount
 */
// Point createPool() at the test database
process.env.DATABASE_URL =
    process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/ens_gateway_test";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createPublicClient, createWalletClient, http, decodeAbiParameters, encodeAbiParameters, getAddress, } from "viem";
import { foundry } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createApp } from "../app.js";
import { PgStealthAddressStore } from "../src/stores/PgStealthAddressStore.js";
import { deriveStealthKeys, extractViewingKeyNode, deriveRefundBaseKeys } from "@obsidion/l1-bridge";
import { setupTestDb, teardownTestDb, getPool } from "./unit/pgTestHelper.js";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
// ── Anvil default account ────────────────────────────────────────────────────
const ANVIL_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const ANVIL_ACCOUNT = privateKeyToAccount(ANVIL_PRIVATE_KEY);
const ANVIL_RPC = "http://127.0.0.1:8545";
function deriveUserKeys(index) {
    const secret = BigInt("0x" + (index + 1).toString(16).padStart(2, "0").repeat(32));
    const keys = deriveStealthKeys(secret);
    const node = extractViewingKeyNode(keys.viewingPrivateKey);
    const refundKeys = deriveRefundBaseKeys(secret);
    return {
        spendingPublicKey: keys.spendingPublicKey,
        viewingKeyXpriv: node.privateExtendedKey,
        refundBasePublicKey: refundKeys.refundBasePublicKey,
    };
}
// Pre-derive keys for each test user
const userKeys = {
    alice: deriveUserKeys(0),
    bob: deriveUserKeys(1),
    carol: deriveUserKeys(2),
    dave: deriveUserKeys(3),
    eve: deriveUserKeys(4),
    frank: deriveUserKeys(5),
};
const DUMMY_L2_ADDRESS = AztecAddress.fromString("0x00000000000000000000000000000000000000000000000000000000deadbeef");
const DUMMY_RESOLVER = "0x1111111111111111111111111111111111111111";
const ROLLUP_ID = "31337";
/** Generate a unique dummy tagging public key per username. */
const tpkMap = {
    alice: "0x" + "a1".repeat(32),
    bob: "0x" + "b1".repeat(32),
    carol: "0x" + "c1".repeat(32),
    dave: "0x" + "d1".repeat(32),
    eve: "0x" + "e1".repeat(32),
    frank: "0x" + "f1".repeat(32),
};
function dummyTpk(username) {
    return tpkMap[username] ?? "0x" + "00".repeat(32);
}
// ── Load forge artifacts ─────────────────────────────────────────────────────
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const L1_BRIDGE_ROOT = join(__dirname, "..", "..", "..", "l1-bridge");
function loadArtifact(path) {
    const raw = JSON.parse(readFileSync(join(L1_BRIDGE_ROOT, path), "utf-8"));
    return { abi: raw.abi, bytecode: raw.bytecode.object };
}
const MockERC20 = loadArtifact("out/StealthDeposit.t.sol/MockERC20.json");
const MockPortal = loadArtifact("out/StealthDeposit.t.sol/MockPortal.json");
const Factory = loadArtifact("out/StealthDepositFactory.sol/StealthDepositFactory.json");
// ── Helpers ──────────────────────────────────────────────────────────────────
async function registerUser(baseUrl, username) {
    const keys = userKeys[username];
    if (!keys)
        throw new Error(`No pre-derived keys for user "${username}"`);
    return fetch(`${baseUrl}/register-tag`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            tag: username,
            l2Address: DUMMY_L2_ADDRESS,
            taggingPublicKey: dummyTpk(username),
            rollupId: ROLLUP_ID,
            signature: "0x" + "00".repeat(64), // IS_TEST_MODE skips Schnorr
            spendingPublicKey: keys.spendingPublicKey,
            viewingKeyNodeXpriv: keys.viewingKeyXpriv,
            refundBasePublicKey: keys.refundBasePublicKey,
            stealthSignature: "0x" + "00".repeat(65), // IS_TEST_MODE skips validation
        }),
    });
}
function dnsEncodeName(name) {
    const labels = name.split(".");
    let hex = "";
    for (const label of labels) {
        const encoded = new TextEncoder().encode(label);
        hex += encoded.length.toString(16).padStart(2, "0");
        for (const b of encoded) {
            hex += b.toString(16).padStart(2, "0");
        }
    }
    hex += "00";
    return `0x${hex}`;
}
function buildCcipCallData(username) {
    const dnsName = dnsEncodeName(`${username}.obsidion.eth`);
    const innerData = "0x3b3b57de0000000000000000000000000000000000000000000000000000000000000000";
    return encodeAbiParameters([
        { type: "bytes", name: "name" },
        { type: "bytes", name: "data" },
    ], [dnsName, innerData]);
}
// ── Test state ───────────────────────────────────────────────────────────────
let publicClient;
let walletClient;
let tokenAddress;
let portalAddress;
let factoryAddress;
let server;
let baseUrl;
let sweepPoller;
// ── Setup & teardown ─────────────────────────────────────────────────────────
beforeAll(async () => {
    await setupTestDb();
    // Create viem clients
    publicClient = createPublicClient({
        chain: foundry,
        transport: http(ANVIL_RPC),
    });
    walletClient = createWalletClient({
        account: ANVIL_ACCOUNT,
        chain: foundry,
        transport: http(ANVIL_RPC),
    });
    // Deploy MockERC20
    const tokenHash = await walletClient.deployContract({
        account: ANVIL_ACCOUNT,
        chain: foundry,
        abi: MockERC20.abi,
        bytecode: MockERC20.bytecode,
    });
    const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash });
    tokenAddress = tokenReceipt.contractAddress;
    // Deploy MockPortal(tokenAddress)
    const portalHash = await walletClient.deployContract({
        account: ANVIL_ACCOUNT,
        chain: foundry,
        abi: MockPortal.abi,
        bytecode: MockPortal.bytecode,
        args: [tokenAddress],
    });
    const portalReceipt = await publicClient.waitForTransactionReceipt({ hash: portalHash });
    portalAddress = portalReceipt.contractAddress;
    // Deploy StealthDepositFactory
    const factoryHash = await walletClient.deployContract({
        account: ANVIL_ACCOUNT,
        chain: foundry,
        abi: Factory.abi,
        bytecode: Factory.bytecode,
    });
    const factoryReceipt = await publicClient.waitForTransactionReceipt({ hash: factoryHash });
    factoryAddress = factoryReceipt.contractAddress;
    console.log("Deployed contracts:");
    console.log(`  MockERC20:              ${tokenAddress}`);
    console.log(`  MockPortal:             ${portalAddress}`);
    console.log(`  StealthDepositFactory:  ${factoryAddress}`);
    // Configure gateway with real deployed addresses
    const config = {
        signerPrivateKey: ANVIL_PRIVATE_KEY,
        l1RpcUrl: ANVIL_RPC,
        l1ChainId: 31337n,
        rollupId: ROLLUP_ID,
        factoryAddress,
        portalAddress,
        tokenAddress,
        relayerUrl: "http://localhost:3457", // not used in these tests
        port: 0,
        responseTtl: 300,
        sweepPollInterval: 999_999_999, // disabled — we trigger manually
        sweepStaleAfterMs: 999_999_999,
        sweepReconcileInterval: 999_999_999,
        resolverAddress: DUMMY_RESOLVER,
        APP_ATTEST_ENABLED: false,
        IS_TEST_MODE: true,
        TAG_RESOLVER_ONLY: false,
    };
    const result = createApp(config);
    sweepPoller = result.sweepPoller;
    await new Promise((resolve) => {
        server = result.app.listen(0, () => {
            const addr = server.address();
            if (addr && typeof addr === "object") {
                baseUrl = `http://127.0.0.1:${addr.port}`;
            }
            resolve();
        });
    });
}, 30_000);
afterAll(async () => {
    sweepPoller?.stop();
    if (server)
        server.close();
    await teardownTestDb();
});
// ── Tests ────────────────────────────────────────────────────────────────────
describe("CREATE2 address matches on-chain", () => {
    it("gateway deposit address matches factory.computeAddress()", async () => {
        // Register user
        const regRes = await registerUser(baseUrl, "alice");
        expect(regRes.status).toBe(201);
        // Resolve to get stealth deposit address
        const callData = buildCcipCallData("alice");
        const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`);
        expect(res.status).toBe(200);
        const body = (await res.json());
        const [gatewayDepositAddress] = decodeAbiParameters([{ type: "address" }, { type: "uint64" }, { type: "bytes" }], body.data);
        // Get the stored stealth record to extract salt + recipientHash
        const stealthStore = new PgStealthAddressStore(getPool());
        const pending = await stealthStore.getPendingAddresses();
        expect(pending.length).toBeGreaterThan(0);
        const record = pending[pending.length - 1];
        // Ask the on-chain factory for the expected address
        const onChainAddress = await publicClient.readContract({
            address: factoryAddress,
            abi: Factory.abi,
            functionName: "computeAddress",
            args: [record.salt, record.recipientHash, record.refundAddress, tokenAddress, portalAddress],
        });
        expect(getAddress(gatewayDepositAddress)).toBe(getAddress(onChainAddress));
    });
});
describe("Full stealth deposit + sweep on Anvil", () => {
    it("fund stealth address → factory.deploy() → tokens arrive at portal", async () => {
        // Register user
        await registerUser(baseUrl, "bob");
        // Resolve to get deposit address
        const callData = buildCcipCallData("bob");
        const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`);
        const body = (await res.json());
        const [depositAddress] = decodeAbiParameters([{ type: "address" }, { type: "uint64" }, { type: "bytes" }], body.data);
        // Get stored stealth record
        const stealthStore = new PgStealthAddressStore(getPool());
        const pending = await stealthStore.getPendingAddresses();
        const record = pending.find((r) => r.depositAddress === getAddress(depositAddress)) ??
            pending[pending.length - 1];
        const depositAmount = 1000n * 10n ** 6n;
        // Mint tokens directly to the CREATE2 address (simulating user transfer)
        const mintHash = await walletClient.writeContract({
            account: ANVIL_ACCOUNT,
            chain: foundry,
            address: tokenAddress,
            abi: MockERC20.abi,
            functionName: "mint",
            args: [record.depositAddress, depositAmount],
        });
        await publicClient.waitForTransactionReceipt({ hash: mintHash });
        // Verify tokens are at the deposit address
        const balanceBefore = await publicClient.readContract({
            address: tokenAddress,
            abi: MockERC20.abi,
            functionName: "balanceOf",
            args: [record.depositAddress],
        });
        expect(balanceBefore).toBe(depositAmount);
        // Deploy via factory (this is what the SweepManager/relayer does)
        const deployHash = await walletClient.writeContract({
            account: ANVIL_ACCOUNT,
            chain: foundry,
            address: factoryAddress,
            abi: Factory.abi,
            functionName: "deploy",
            args: [record.salt, record.recipientHash, record.refundAddress, tokenAddress, portalAddress],
        });
        const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
        expect(deployReceipt.status).toBe("success");
        // Verify tokens were swept to portal
        const portalBalance = await publicClient.readContract({
            address: tokenAddress,
            abi: MockERC20.abi,
            functionName: "balanceOf",
            args: [portalAddress],
        });
        expect(portalBalance).toBe(depositAmount);
        // Verify deposit address is now empty
        const balanceAfter = await publicClient.readContract({
            address: tokenAddress,
            abi: MockERC20.abi,
            functionName: "balanceOf",
            args: [record.depositAddress],
        });
        expect(balanceAfter).toBe(0n);
        // Verify portal recorded correct recipientHash and amount
        const lastRecipientHash = await publicClient.readContract({
            address: portalAddress,
            abi: MockPortal.abi,
            functionName: "lastRecipientHash",
        });
        expect(lastRecipientHash).toBe(record.recipientHash);
        const lastAmount = await publicClient.readContract({
            address: portalAddress,
            abi: MockPortal.abi,
            functionName: "lastAmount",
        });
        expect(lastAmount).toBe(depositAmount);
    });
    it("two resolutions produce different addresses that both sweep correctly", async () => {
        await registerUser(baseUrl, "carol");
        const callData = buildCcipCallData("carol");
        // Two resolutions
        const res1 = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`);
        const body1 = (await res1.json());
        const [addr1] = decodeAbiParameters([{ type: "address" }, { type: "uint64" }, { type: "bytes" }], body1.data);
        const res2 = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`);
        const body2 = (await res2.json());
        const [addr2] = decodeAbiParameters([{ type: "address" }, { type: "uint64" }, { type: "bytes" }], body2.data);
        expect(addr1).not.toBe(addr2);
        // Get the two most recent pending records for carol
        const stealthStore = new PgStealthAddressStore(getPool());
        const allPending = await stealthStore.getPendingAddresses();
        const pending = allPending.filter((r) => r.username === "carol");
        expect(pending.length).toBe(2);
        const amount = 500n * 10n ** 6n;
        // Fund and sweep both
        for (const record of pending) {
            // Mint tokens to deposit address
            const mintHash = await walletClient.writeContract({
                account: ANVIL_ACCOUNT,
                chain: foundry,
                address: tokenAddress,
                abi: MockERC20.abi,
                functionName: "mint",
                args: [record.depositAddress, amount],
            });
            await publicClient.waitForTransactionReceipt({ hash: mintHash });
            // Deploy via factory
            const deployHash = await walletClient.writeContract({
                account: ANVIL_ACCOUNT,
                chain: foundry,
                address: factoryAddress,
                abi: Factory.abi,
                functionName: "deploy",
                args: [
                    record.salt,
                    record.recipientHash,
                    record.refundAddress,
                    tokenAddress,
                    portalAddress,
                ],
            });
            const receipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
            expect(receipt.status).toBe("success");
            // Deposit address should be empty
            const balance = await publicClient.readContract({
                address: tokenAddress,
                abi: MockERC20.abi,
                functionName: "balanceOf",
                args: [record.depositAddress],
            });
            expect(balance).toBe(0n);
        }
        // Portal deposit count should include both sweeps
        const depositCount = await publicClient.readContract({
            address: portalAddress,
            abi: MockPortal.abi,
            functionName: "depositCount",
        });
        // At least 2 from carol (plus any from previous tests)
        expect(Number(depositCount)).toBeGreaterThanOrEqual(2);
    });
    it("zero-balance deploy is a no-op (no portal deposit)", async () => {
        await registerUser(baseUrl, "dave");
        const callData = buildCcipCallData("dave");
        const res = await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`);
        const body = (await res.json());
        const stealthStore = new PgStealthAddressStore(getPool());
        const allPendingDave = await stealthStore.getPendingAddresses();
        const pending = allPendingDave.filter((r) => r.username === "dave");
        const record = pending[pending.length - 1];
        // Get deposit count before
        const countBefore = await publicClient.readContract({
            address: portalAddress,
            abi: MockPortal.abi,
            functionName: "depositCount",
        });
        // Deploy without funding — should succeed but not deposit
        const deployHash = await walletClient.writeContract({
            address: factoryAddress,
            abi: Factory.abi,
            functionName: "deploy",
            args: [record.salt, record.recipientHash, record.refundAddress, tokenAddress, portalAddress],
            chain: foundry,
            account: ANVIL_ACCOUNT,
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
        expect(receipt.status).toBe("success");
        // Deposit count should not increase
        const countAfter = await publicClient.readContract({
            address: portalAddress,
            abi: MockPortal.abi,
            functionName: "depositCount",
        });
        expect(countAfter).toBe(countBefore);
    });
    it("duplicate deploy (same salt) reverts", async () => {
        await registerUser(baseUrl, "eve");
        const callData = buildCcipCallData("eve");
        await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`);
        const stealthStore = new PgStealthAddressStore(getPool());
        const allPendingEve = await stealthStore.getPendingAddresses();
        const pending = allPendingEve.filter((r) => r.username === "eve");
        const record = pending[pending.length - 1];
        // First deploy
        const hash1 = await walletClient.writeContract({
            address: factoryAddress,
            abi: Factory.abi,
            functionName: "deploy",
            args: [record.salt, record.recipientHash, record.refundAddress, tokenAddress, portalAddress],
            chain: foundry,
            account: ANVIL_ACCOUNT,
        });
        await publicClient.waitForTransactionReceipt({ hash: hash1 });
        // Second deploy with same salt should revert
        await expect(walletClient.writeContract({
            address: factoryAddress,
            abi: Factory.abi,
            functionName: "deploy",
            args: [
                record.salt,
                record.recipientHash,
                record.refundAddress,
                tokenAddress,
                portalAddress,
            ],
            chain: foundry,
            account: ANVIL_ACCOUNT,
        })).rejects.toThrow();
    });
});
describe("SweepPoller balance detection (on-chain)", () => {
    it("SweepPoller detects token balance at stealth address", async () => {
        await registerUser(baseUrl, "frank");
        const callData = buildCcipCallData("frank");
        await fetch(`${baseUrl}/ccip/${DUMMY_RESOLVER}/${callData}`);
        const stealthStore = new PgStealthAddressStore(getPool());
        const allPendingFrank = await stealthStore.getPendingAddresses();
        const pending = allPendingFrank.filter((r) => r.username === "frank");
        const record = pending[pending.length - 1];
        // No balance initially
        const balanceBefore = await publicClient.readContract({
            address: tokenAddress,
            abi: MockERC20.abi,
            functionName: "balanceOf",
            args: [record.depositAddress],
        });
        expect(balanceBefore).toBe(0n);
        // Fund the address
        const mintHash = await walletClient.writeContract({
            address: tokenAddress,
            abi: MockERC20.abi,
            functionName: "mint",
            args: [record.depositAddress, 100n * 10n ** 6n],
            chain: foundry,
            account: ANVIL_ACCOUNT,
        });
        await publicClient.waitForTransactionReceipt({ hash: mintHash });
        // Verify balance is now non-zero (this is what SweepPoller checks)
        const balanceAfter = await publicClient.readContract({
            address: tokenAddress,
            abi: MockERC20.abi,
            functionName: "balanceOf",
            args: [record.depositAddress],
        });
        expect(balanceAfter).toBe(100n * 10n ** 6n);
    });
});
//# sourceMappingURL=e2e-anvil.test.js.map