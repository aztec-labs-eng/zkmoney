/**
 * Bridge Service - Orchestrates the full L1→L2 bridging flow
 *
 * Uses SweepManager (CREATE2 stealth deposits) for L1 operations
 * and L2Claimer for claiming tokens on L2.
 */
import { EthAddress } from "@aztec/aztec.js/addresses";
import { Fr } from "@aztec/aztec.js/fields";
import { createLogger } from "@aztec/foundation/log";
import { SweepManager, BALANCE_OF_ABI } from "@obsidion/l1-bridge";
import { L2Claimer } from "./L2Claimer.js";
import { L1Withdrawer } from "./L1Withdrawer.js";
import { ServiceContractBase } from "@obsidion/sdk";
import { createPublicClient, http } from "viem";
import { CLAIM_TIMEOUT_MS } from "./constants.js";
import { withTimeout } from "./utils.js";
import { classifyClaimError, MessageAlreadyNullifiedError } from "./errors.js";
export class BridgeService extends ServiceContractBase {
    publicClient;
    sweepManager;
    l2Claimer;
    l1Withdrawer;
    serviceLogger;
    serviceConfig;
    adminAccount;
    relayerAccount;
    tokenAddress;
    constructor(config, wallet, adminAccount, relayerAccount) {
        super("obsidionTokenBridge", wallet, undefined, adminAccount);
        this.serviceConfig = config;
        this.adminAccount = adminAccount;
        this.relayerAccount = relayerAccount ?? adminAccount;
        this.serviceLogger = createLogger("BridgeService");
        this.publicClient = createPublicClient({
            transport: http(config.l1Config.l1RpcUrl),
        });
        // CREATE2 stealth sweep flow
        const factoryAddress = config.l1Config.factoryAddress;
        if (factoryAddress) {
            const sweepConfig = {
                l1RpcUrl: config.l1Config.l1RpcUrl,
                chainId: config.l1Config.chainId,
                factoryAddress,
                portalAddress: config.l1Config.portalAddress,
                tokenAddress: config.l1Config.tokenAddress,
                l2BridgeAddress: config.l1Config.l2BridgeAddress,
                logScanChunkBlocks: config.logScanChunkBlocks,
                logScanLookbackBlocks: config.logScanLookbackBlocks,
            };
            this.sweepManager = new SweepManager(sweepConfig);
            if (config.relayerPrivateKey) {
                this.sweepManager.setRelayer(config.relayerPrivateKey, config.l1Chain);
            }
        }
    }
    // ===========================================================================
    // L2 Bridge Deployment & Config
    // ===========================================================================
    async deployL2Bridge(params, sendOptions) {
        const adminAddress = params.adminAddress ?? this.adminAccount.getAddress();
        this.serviceLogger.info("Deploying L2 bridge contract...");
        const deployed = await this.deployContract([
            adminAddress,
            EthAddress.fromString(params.portalAddress),
            new Fr(this.serviceConfig.l1ChainId),
        ], sendOptions);
        if (!deployed) {
            throw new Error("Failed to deploy L2 bridge contract");
        }
        this.serviceLogger.info(`L2 bridge deployed at: ${deployed.address.toString()}`);
        await this.initializeL2Claimer();
        return deployed;
    }
    async setToken(tokenAddress, sendOptions) {
        const bridge = await this.getBridgeContract();
        this.serviceLogger.info(`Setting token on bridge to: ${tokenAddress.toString()}`);
        const { receipt } = await bridge.methods
            .set_token(tokenAddress)
            .send(sendOptions ?? { from: this.adminAccount.getAddress() });
        this.tokenAddress = tokenAddress;
        await this.initializeL2Claimer();
        return receipt;
    }
    async initializeL2ClaimerWithToken(tokenAddress) {
        this.tokenAddress = tokenAddress;
        await this.initializeL2Claimer();
    }
    async initializeL2Claimer() {
        if (!this.tokenAddress) {
            this.serviceLogger.warn("L2Claimer not initialized - tokenAddress not set");
            return;
        }
        const bridgeAddress = await this.getContractAddress();
        const bridgeArtifact = await this.contractService.getArtifactForContract(this.contractName);
        this.l2Claimer = new L2Claimer(this.wallet, this.relayerAccount, {
            bridgeAddress,
            bridgeArtifact,
            tokenAddress: this.tokenAddress,
            portalAddress: this.serviceConfig.l1Config.portalAddress,
            l1ChainId: this.serviceConfig.l1ChainId,
            timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
            network: this.serviceConfig.network,
            feePaymentMethod: this.serviceConfig.feePaymentMethod,
        });
    }
    async initializeL1Withdrawer() {
        const nodeInfo = await this.wallet.node.getNodeInfo();
        this.l1Withdrawer = new L1Withdrawer(this.wallet.node, this.wallet, this.adminAccount, {
            portalAddress: this.serviceConfig.l1Config.portalAddress,
            tokenAddress: this.serviceConfig.l1Config.tokenAddress,
            outboxAddress: nodeInfo.l1ContractAddresses.outboxAddress.toString(),
            rollupAddress: nodeInfo.l1ContractAddresses.rollupAddress.toString(),
            l1RpcUrl: this.serviceConfig.l1Config.l1RpcUrl,
            relayerPrivateKey: this.serviceConfig.relayerPrivateKey,
            l1Chain: this.serviceConfig.l1Chain,
            timeoutSeconds: this.serviceConfig.l2TimeoutSeconds ?? 300,
            network: this.serviceConfig.network,
            feePaymentMethod: this.serviceConfig.feePaymentMethod,
        });
    }
    async registerBridgeContracts() {
        const bridgeAddress = await this.getContractAddress();
        await this.contractService.registerContractWithAddress(bridgeAddress, "obsidionTokenBridge");
        if (this.tokenAddress) {
            await this.contractService.registerContractWithAddress(this.tokenAddress, "USDC");
        }
    }
    // ===========================================================================
    // Accessors
    // ===========================================================================
    async getBridgeAddress() {
        return this.getContractAddress();
    }
    async getBridgeContract() {
        return (await this.getContract());
    }
    getSweepManager() {
        if (!this.sweepManager) {
            throw new Error("SweepManager not configured. Set factoryAddress in config.");
        }
        return this.sweepManager;
    }
    getL2Claimer() {
        if (!this.l2Claimer) {
            throw new Error("L2 claimer not initialized. Deploy the bridge first with deployL2Bridge()");
        }
        return this.l2Claimer;
    }
    getRelayerAddress() {
        return this.relayerAccount.getAddress().toString();
    }
    // ===========================================================================
    // L1 Operations
    // ===========================================================================
    async getDepositBalance(eoaAddress) {
        const balance = await this.publicClient.readContract({
            address: this.serviceConfig.l1Config.tokenAddress,
            abi: BALANCE_OF_ABI,
            functionName: "balanceOf",
            args: [eoaAddress],
        });
        return balance;
    }
    // ===========================================================================
    // L2 Operations
    // ===========================================================================
    async claimOnL2(params, feePaymentMethod) {
        return this.getL2Claimer().claimPrivate(params, feePaymentMethod);
    }
    // ===========================================================================
    // L2→L1 Withdrawal
    // ===========================================================================
    async withdrawFromL1(params) {
        if (!this.l1Withdrawer) {
            await this.initializeL1Withdrawer();
        }
        return this.l1Withdrawer.withdrawToL1({
            blockNumber: params.blockNumber,
            amount: params.amount,
            recipient: params.recipient,
            l2BridgeAddress: await this.getContractAddress(),
            l2TxHash: params.l2TxHash,
        });
    }
    // ===========================================================================
    // Full Flow: Stealth Sweep + L2 Claim
    // ===========================================================================
    async processDeposit(salt, recipientHash, refundAddress, recipient, claimParams, feePaymentMethod, onPhase) {
        this.serviceLogger.info(`Processing stealth deposit for ${recipient.toString()}`);
        // Step 1: Deploy stealth contract + sweep via factory.
        //
        // If a previous attempt actually completed the sweep on-chain but the
        // relayer/gateway crashed before recording it, the StealthDeposit
        // address already has bytecode at it and CREATE2 will revert. We catch
        // that specific case and recover the historical DepositToAztec event so
        // we can still run the L2 claim — otherwise the user's funds are
        // bridged on L1 forever with nobody to claim them.
        await onPhase?.("sweeping");
        const sweepManager = this.getSweepManager();
        let sweep;
        try {
            sweep = await sweepManager.submitSweep(salt, recipientHash, refundAddress);
            this.serviceLogger.info(`Sweep complete: ${sweep.txHash}`);
            this.serviceLogger.info(`  Amount: ${sweep.amount}, Message leaf: ${sweep.messageLeafIndex}`);
        }
        catch (sweepErr) {
            const depositAddress = sweepManager.getStealthDepositAddress(recipientHash, refundAddress);
            const alreadyDeployed = await sweepManager.isAlreadyDeployed(depositAddress);
            if (!alreadyDeployed) {
                // Genuine revert — propagate so the gateway sees a failed job and
                // retries on its next reconcile tick.
                throw sweepErr;
            }
            this.serviceLogger.warn(`Sweep reverted but ${depositAddress} already has bytecode — recovering historical DepositToAztec event for ${recipientHash}`);
            sweep = await sweepManager.findHistoricalDepositEvent(recipientHash);
            // Patch in the deposit address so callers / logs are coherent.
            sweep = { ...sweep, depositAddress };
            this.serviceLogger.info(`Recovered prior sweep: amount=${sweep.amount}, messageLeaf=${sweep.messageLeafIndex}, originalTx=${sweep.txHash}`);
        }
        // Step 2: Claim on L2
        await onPhase?.("claiming", { sweepTxHash: sweep.txHash });
        const fullClaimParams = {
            ...claimParams,
            amount: sweep.amount,
            messageLeafIndex: sweep.messageLeafIndex,
            recipientHash: sweep.recipientHash,
        };
        let claimReceipt;
        let claimAlreadyNullified = false;
        try {
            claimReceipt = await withTimeout(this.claimOnL2(fullClaimParams, feePaymentMethod), CLAIM_TIMEOUT_MS, "claimOnL2");
        }
        catch (claimErr) {
            // If the L1→L2 message has already been nullified, the previous run
            // (the one whose sweep we recovered) had already finished the L2
            // claim before crashing. The deposit is fully complete on both
            // chains — re-claiming is impossible by design (nullifiers are
            // single-use). Treat this as success rather than failing the job
            // and looping forever via the gateway's reconcile loop.
            const classified = classifyClaimError(claimErr);
            if (classified instanceof MessageAlreadyNullifiedError) {
                this.serviceLogger.warn(`L1→L2 message for ${recipientHash} already nullified — claim was processed in a previous run, treating as complete`);
                claimAlreadyNullified = true;
            }
            else {
                throw claimErr;
            }
        }
        if (claimAlreadyNullified) {
            this.serviceLogger.info(`Deposit processed: sweep=${sweep.txHash}, claim=(already-nullified)`);
        }
        else if (claimReceipt) {
            this.serviceLogger.info(`Deposit processed: sweep=${sweep.txHash}, claim=${claimReceipt.txHash}`);
        }
        return {
            sweep,
            claimReceipt,
            claimAlreadyNullified,
            recipient,
            amount: sweep.amount,
        };
    }
}
//# sourceMappingURL=BridgeService.js.map