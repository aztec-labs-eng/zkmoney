/**
 * Bridge Service - Orchestrates the full L1→L2 bridging flow
 *
 * Uses SweepManager (CREATE2 stealth deposits) for L1 operations
 * and L2Claimer for claiming tokens on L2.
 */
import { AztecAddress } from "@aztec/aztec.js/addresses";
import { SweepManager, type SweepManagerConfig } from "@obsidion/l1-bridge";
import { L2Claimer, type ClaimParams } from "./L2Claimer.js";
import { ServiceContractBase, ObsidionTokenBridgeContract, type NetworkType } from "@obsidion/sdk";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import type { BaseAccount } from "@aztec/aztec.js/account";
import type { FeePaymentMethod } from "@aztec/aztec.js/fee";
import type { TxReceipt } from "@aztec/stdlib/tx";
import type { Address, Chain, Hex } from "viem";
import type { BridgeResult } from "./types.js";
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts";
import type { JobPhase } from "./JobQueue.js";
/**
 * Configuration for BridgeService
 */
export interface BridgeServiceConfig {
    /** L1 bridge configuration */
    l1Config: SweepManagerConfig;
    /** Relayer private key (for sponsoring L1 txs). Optional in sandbox mode. */
    relayerPrivateKey?: Hex;
    /** L1 chain definition */
    l1Chain: Chain;
    /** L1 chain ID (for bridge deployment) */
    l1ChainId: bigint;
    /** Timeout for L2 operations (in seconds) */
    l2TimeoutSeconds?: number;
    /** Whether running in sandbox mode */
    network: NetworkType;
    /** StealthDepositFactory address (required for sweep operations) */
    factoryAddress?: Address;
    /** Block window size for historical log scans (default 10, override for paid RPC tiers) */
    logScanChunkBlocks?: number;
    /** Total blocks to look back when recovering historical events (default 100k) */
    logScanLookbackBlocks?: number;
    /** Fee payment method for sponsored claims */
    feePaymentMethod?: FeePaymentMethod;
}
/**
 * Parameters for deploying the L2 bridge
 */
export interface DeployL2BridgeParams {
    adminAddress?: AztecAddress;
    tokenAddress: AztecAddress;
    portalAddress: Address;
}
export declare class BridgeService extends ServiceContractBase {
    private publicClient;
    private sweepManager?;
    private l2Claimer?;
    private l1Withdrawer?;
    private serviceLogger;
    private serviceConfig;
    private adminAccount;
    private relayerAccount;
    private tokenAddress?;
    constructor(config: BridgeServiceConfig, wallet: ObsidionWalletBackend, adminAccount: BaseAccount, relayerAccount?: BaseAccount);
    deployL2Bridge(params: DeployL2BridgeParams, sendOptions?: SendInteractionOptions): Promise<ObsidionTokenBridgeContract>;
    setToken(tokenAddress: AztecAddress, sendOptions?: SendInteractionOptions): Promise<TxReceipt>;
    initializeL2ClaimerWithToken(tokenAddress: AztecAddress): Promise<void>;
    private initializeL2Claimer;
    private initializeL1Withdrawer;
    registerBridgeContracts(): Promise<void>;
    getBridgeAddress(): Promise<AztecAddress>;
    getBridgeContract(): Promise<ObsidionTokenBridgeContract>;
    getSweepManager(): SweepManager;
    getL2Claimer(): L2Claimer;
    getRelayerAddress(): string;
    getDepositBalance(eoaAddress: Address): Promise<bigint>;
    claimOnL2(params: ClaimParams, feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt>;
    withdrawFromL1(params: {
        blockNumber: number;
        amount: bigint;
        recipient: Address;
        l2TxHash: Hex;
    }): Promise<Hex>;
    processDeposit(salt: Hex, recipientHash: Hex, refundAddress: Address, recipient: AztecAddress, claimParams: Omit<ClaimParams, "amount" | "messageLeafIndex" | "recipientHash">, feePaymentMethod?: FeePaymentMethod, onPhase?: (phase: JobPhase, partialResult?: {
        sweepTxHash?: Hex;
    }) => void | Promise<void>): Promise<BridgeResult>;
}
//# sourceMappingURL=BridgeService.d.ts.map