var Network;
(function (Network) {
    Network["TESTNET"] = "testnet";
    Network["SANDBOX"] = "sandbox";
    Network["MAINNET"] = "mainnet";
})(Network || (Network = {}));
const DUMMY_HEX = "0x0000000000000000000000000000000000000000";
const DUMMY_KEY = "0x0000000000000000000000000000000000000000000000000000000000000001";
export async function loadConfig() {
    const tagResolverOnly = process.env.TAG_RESOLVER_ONLY === "true";
    if (tagResolverOnly) {
        return {
            signerPrivateKey: DUMMY_KEY,
            l1RpcUrl: "",
            l1ChainId: 0n,
            rollupId: "",
            factoryAddress: DUMMY_HEX,
            portalAddress: DUMMY_HEX,
            tokenAddress: DUMMY_HEX,
            relayerUrl: "",
            port: parseInt(process.env.PORT ?? "5030", 10),
            responseTtl: 0,
            sweepPollInterval: 999_999_999,
            sweepStaleAfterMs: 999_999_999,
            sweepReconcileInterval: 999_999_999,
            resolverAddress: DUMMY_HEX,
            APP_ATTEST_ENABLED: process.env.APP_ATTEST_ENABLED === "true",
            IS_TEST_MODE: process.env.IS_TEST_MODE === "true",
            TAG_RESOLVER_ONLY: true,
        };
    }
    const signerPrivateKey = process.env.GATEWAY_SIGNER_PRIVATE_KEY;
    if (!signerPrivateKey)
        throw new Error("GATEWAY_SIGNER_PRIVATE_KEY is required");
    // L1 addresses: always from ContractService (address registry is the source of truth).
    // The package id is held in a variable so vitest/vite cannot statically resolve it —
    // tests that never call loadConfig() never trigger @obsidion/contracts resolution, and
    // CI can skip building its dist/. Node's ESM resolver handles it at runtime in prod.
    const contractsPkg = "@obsidion/contracts";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { ContractService, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION } = (await import(contractsPkg));
    const network = process.env.NETWORK ?? Network.SANDBOX;
    const registryUrl = process.env.ADDRESS_REGISTRY_URL;
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network);
    const cs = ContractService.getInstance(storage, undefined, undefined, network, undefined, registryUrl);
    const l1 = await cs.getL1Addresses();
    // Reset singleton so full initialization by another consumer isn't blocked
    ContractService.resetInstance();
    console.log(`  L1 addresses loaded from ContractService (${network})`);
    // Fetch rollupId from Aztec node if not set via env
    let rollupId = process.env.ROLLUP_ID ?? "";
    if (!rollupId) {
        const aztecNodeUrl = process.env.AZTEC_NODE_URL ?? "http://localhost:8080";
        try {
            const nodeRes = await fetch(aztecNodeUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
            });
            const nodeData = await nodeRes.json();
            rollupId = nodeData?.result?.l1ContractAddresses?.rollupAddress ?? "";
            if (rollupId) {
                console.log(`  Rollup ID fetched from Aztec node: ${rollupId}`);
            }
        }
        catch (err) {
            console.warn(`  Could not fetch rollup ID from Aztec node:`, err);
        }
    }
    return {
        signerPrivateKey,
        l1RpcUrl: process.env.L1_RPC_URL ??
            (network === Network.SANDBOX
                ? process.env.L1_RPC_URL_SANDBOX
                : process.env.L1_RPC_URL_TESTNET) ??
            "http://localhost:8545",
        l1ChainId: BigInt(process.env.L1_CHAIN_ID ?? "31337"),
        rollupId,
        factoryAddress: l1.factory,
        portalAddress: l1.portal,
        tokenAddress: l1.token,
        relayerUrl: process.env.RELAYER_URL ?? "http://localhost:3457",
        port: parseInt(process.env.PORT ?? "5030", 10),
        responseTtl: parseInt(process.env.RESPONSE_TTL ?? "300", 10),
        sweepPollInterval: parseInt(process.env.SWEEP_POLL_INTERVAL ?? "15000", 10),
        sweepStaleAfterMs: parseInt(process.env.SWEEP_STALE_AFTER_MS ?? "600000", 10),
        sweepReconcileInterval: parseInt(process.env.SWEEP_RECONCILE_INTERVAL ?? "30000", 10),
        resolverAddress: l1.resolver || DUMMY_HEX,
        APP_ATTEST_ENABLED: process.env.APP_ATTEST_ENABLED === "true",
        IS_TEST_MODE: process.env.IS_TEST_MODE === "true",
        TAG_RESOLVER_ONLY: false,
    };
}
//# sourceMappingURL=config.js.map