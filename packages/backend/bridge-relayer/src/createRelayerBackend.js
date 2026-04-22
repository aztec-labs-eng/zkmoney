/**
 * Reusable helper to bootstrap the relayer's PXE, admin account,
 * ContractService singleton and BridgeService instance.
 *
 * Used by:
 *   - app.ts (production server startup)
 *   - e2e tests that need a real BridgeService without copy-pasting setup code
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node";
import { AztecAddress } from "@aztec/aztec.js/addresses";
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC";
import { createLogger } from "@aztec/foundation/log";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import { BridgeService } from "./BridgeService.js";
import { ContractService, NodeContractServiceStorage, CONTRACT_SERVICE_VERSION, getSponsoredFPCInstance, getSponsoredFeePaymentMethod, DEFAULT_CONTRACTS, Network, } from "@obsidion/sdk";
import { FPCDeployer } from "../../fees/src/FPCDeployer.js";
export async function createRelayerBackend(config, store) {
    const logger = createLogger("RelayerBackend");
    const aztecNode = createAztecNodeClient(config.aztecNodeUrl);
    const proverEnabled = config.network !== Network.SANDBOX;
    const backend = await ObsidionWalletBackend.create(aztecNode, {
        dataDirectory: config.dataDirectory ?? `pxe-relayer-${Date.now()}`,
        proverEnabled,
    });
    logger.info(`PXE created (prover: ${proverEnabled ? "enabled" : "disabled"})`);
    // Register sponsored FPC
    let sponsoredFeePaymentMethod;
    if (config.sponsoredFpcAddress) {
        // Use custom SponsorFPC (deployed on testnet)
        const fpcDeployer = new FPCDeployer(backend);
        sponsoredFeePaymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC(config.sponsoredFpcAddress);
        logger.info(`Using custom SponsorFPC: ${config.sponsoredFpcAddress.slice(0, 10)}...`);
    }
    else {
        // Use Aztec Labs default SponsoredFPC (sandbox)
        const sponsoredFPCInstance = await getSponsoredFPCInstance();
        await backend.pxe.registerContract({
            instance: sponsoredFPCInstance,
            artifact: SponsoredFPCContractArtifact,
        });
        sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(backend.pxe);
    }
    // Admin account — required, derived deterministically from secret key
    const { Fr } = await import("@aztec/aztec.js/fields");
    const adminSecretKey = Fr.fromString(config.adminSecretKey);
    const adminAccount = (await backend.getAdminAccount(adminSecretKey, Fr.ONE));
    console.log(`  Admin account: ${adminAccount.getAddress().toString().slice(0, 10)}...`);
    // Relayer account — optional separate key. If not provided, admin acts as relayer.
    let relayerAccount = adminAccount;
    if (config.relayerSecretKey) {
        const relayerSecretKey = Fr.fromString(config.relayerSecretKey);
        relayerAccount = (await backend.getAdminAccount(relayerSecretKey, Fr.ONE));
        console.log(`  Relayer account: ${relayerAccount.getAddress().toString().slice(0, 10)}...`);
    }
    else {
        console.log(`  Relayer account: admin (no separate RELAYER_SECRET_KEY)`);
    }
    const networkType = config.network ?? Network.SANDBOX;
    // Initialize ContractService singleton
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, networkType);
    const contractService = ContractService.getInstance(storage, aztecNode, backend.pxe, networkType, {
        useHardcodedArtifact: true,
        useLocalArtifactForToken: true,
    });
    // Override contract addresses from config (registry may have stale addresses)
    if (config.l2BridgeAddress) {
        await storage.setContractAddress("obsidionTokenBridge", config.l2BridgeAddress);
        logger.info(`Overriding bridge address: ${config.l2BridgeAddress.toString().slice(0, 10)}...`);
    }
    if (config.l2TokenAddress) {
        await storage.setContractAddress("USDC", config.l2TokenAddress);
        logger.info(`Overriding token address: ${config.l2TokenAddress.toString().slice(0, 10)}...`);
    }
    const l2BridgePlaceholder = AztecAddress.ZERO;
    const bridgeServiceConfig = {
        l1Config: {
            l1RpcUrl: config.l1RpcUrl,
            chainId: config.l1ChainId,
            portalAddress: config.portalAddress,
            tokenAddress: config.tokenAddress,
            l2BridgeAddress: config.l2BridgeAddress ?? AztecAddress.ZERO,
            factoryAddress: config.factoryAddress,
        },
        relayerPrivateKey: config.relayerPrivateKey,
        l1Chain: config.l1Chain,
        l1ChainId: config.l1ChainId,
        l2TimeoutSeconds: config.l2TimeoutSeconds ?? 300,
        network: networkType,
        logScanChunkBlocks: config.logScanChunkBlocks,
        logScanLookbackBlocks: config.logScanLookbackBlocks,
        feePaymentMethod: sponsoredFeePaymentMethod,
    };
    const bridgeService = new BridgeService(bridgeServiceConfig, backend, adminAccount, relayerAccount);
    // Register L2 contract artifacts on PXE so public function simulation works.
    // When the relayer processes a sweep, the PXE needs to resolve public_dispatch
    // on both the bridge and token contracts during transaction simulation.
    if (config.l2BridgeAddress && config.l2BridgeAddress !== l2BridgePlaceholder) {
        try {
            const bridgeArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.obsidionTokenBridge);
            const bridgeInstance = await aztecNode.getContract(config.l2BridgeAddress);
            if (bridgeInstance) {
                await backend.pxe.registerContract({ instance: bridgeInstance, artifact: bridgeArtifact });
                logger.info(`Registered bridge artifact on PXE: ${config.l2BridgeAddress.toString().slice(0, 10)}...`);
            }
        }
        catch (err) {
            logger.warn(`Could not register bridge artifact: ${err}`);
        }
    }
    if (config.l2TokenAddress) {
        try {
            const tokenAddr = config.l2TokenAddress;
            const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC);
            const tokenInstance = await aztecNode.getContract(tokenAddr);
            if (tokenInstance) {
                await backend.pxe.registerContract({ instance: tokenInstance, artifact: tokenArtifact });
                logger.info(`Registered token artifact on PXE: ${config.l2TokenAddress.toString().slice(0, 10)}...`);
            }
            // Initialize L2 claimer with the token address so processDeposit can claim on L2
            await bridgeService.initializeL2ClaimerWithToken(tokenAddr);
            logger.info(`L2Claimer initialized with token: ${config.l2TokenAddress.toString().slice(0, 10)}...`);
        }
        catch (err) {
            logger.warn(`Could not register token artifact: ${err}`);
        }
    }
    return {
        backend,
        adminAccount: adminAccount,
        relayerAccount: relayerAccount,
        bridgeService,
        sponsoredFeePaymentMethod,
        contractService,
        store,
    };
}
//# sourceMappingURL=createRelayerBackend.js.map