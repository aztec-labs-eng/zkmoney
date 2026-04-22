import { Fr, Fq } from "@aztec/aztec.js/fields";
import { Account } from "@aztec/aztec.js/account";
import { DeployOptions } from "@aztec/aztec.js/contracts";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { ContractService, Network } from "@obsidion/sdk";
import { FPCDeployer, RegisteredFPC } from "./FPCDeployer.js";
import { FeeJuiceBridgeHandler } from "./FeeJuiceBridgeHandler.js";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
export declare const SANDBOX_URL = "http://localhost:8080";
/**
 * FPCManager - A dedicated wallet service for deploying and managing FPCs
 *
 * This service orchestrates:
 * - SponsorFPC contract deployment
 * - Fee juice bridging and claiming
 * - Balance management
 *
 * Can be used in two ways:
 * 1. Direct construction with dependencies (preferred for index.ts)
 * 2. FPCManager.create() factory for standalone scripts
 */
export declare class FPCManager {
    private wallet;
    private contractService;
    private fpcService;
    private bridgingService;
    private adminAccount;
    private sponsoredFPCAddress;
    /**
     * Create a FPCManager with explicit dependencies (preferred for index.ts)
     */
    constructor(wallet: ObsidionWalletBackend, fpcService: FPCDeployer, bridgingService: FeeJuiceBridgeHandler, adminAccount: Account, contractService?: ContractService);
    /**
     * Create and initialize a new FPCManager instance (for standalone scripts)
     * This is the factory method for scripts that need to create everything from scratch
     */
    static create(options?: {
        nodeUrl?: string;
        l1RpcUrl?: string;
        l1ChainId?: number;
        mnemonic?: string;
        hdIndex?: number;
        adminSecretKey?: Fr;
        adminSalt?: Fr;
        adminSigningKey?: Fq;
        sponsoredFpcAddress?: string;
    }): Promise<FPCManager>;
    /**
     * Deploy our own Sponsored FPC with full funding flow
     */
    deploySponsoredFPCWithFunding(options: {
        network: Network;
        existingSponsoredPaymentMethod?: FeePaymentMethod;
        feeJuiceAmount?: bigint;
        minBalanceThreshold?: bigint;
        bridgeTimeoutSeconds?: number;
    }): Promise<RegisteredFPC>;
    /**
     * Deploy Sponsored FPC without funding (for sandbox where fee juice is free)
     */
    deploySponsoredFPC(deployOptions?: DeployOptions): Promise<RegisteredFPC>;
    /**
     * Bridge and claim fee juice to the admin account
     */
    getFeeJuiceAndDeploy(amount: bigint, isSandbox: boolean, recipientAddress?: AztecAddress, feePaymentMethod?: FeePaymentMethod): Promise<bigint>;
    /**
     * Top up an existing Sponsored FPC with fee juice
     */
    topFPCWithFeeJuice(amount: bigint, fpcAddress: AztecAddress, isSandbox: boolean, feePaymentMethod?: FeePaymentMethod): Promise<bigint>;
    /**
     * Get the current balance of a Sponsored FPC
     */
    getFPCBalance(fpcAddress: AztecAddress): Promise<bigint>;
    /**
     * Deploy a ObsidionFPC contract and fund it with fee juice.
     *
     * @param operatorAddress - The operator who receives token payments
     * @param operatorPubkeyX - Operator's Grumpkin public key x coordinate
     * @param operatorPubkeyY - Operator's Grumpkin public key y coordinate
     * @param options - Deployment and funding options
     * @returns Deployed FPC contract details
     */
    deployAndFundObsidionFPC(operatorAddress: AztecAddress, operatorPubkeyX: Fr, operatorPubkeyY: Fr, certChainVkeyHash: Fr, options: {
        network: Network;
        existingSponsoredPaymentMethod?: FeePaymentMethod;
        feeJuiceAmount?: bigint;
        minBalanceThreshold?: bigint;
        bridgeTimeoutSeconds?: number;
    }): Promise<RegisteredFPC>;
    /**
     * Get the deployed Sponsored FPC address
     */
    getSponsoredFPCAddress(): AztecAddress;
    /**
     * Get the admin/deployer account
     */
    getDeployerAccount(): Account;
    /**
     * Alias for getDeployerAccount (for backward compatibility)
     */
    getAdminAccount(): Account;
    /**
     * Get the wallet instance
     */
    getWallet(): ObsidionWalletBackend;
    /**
     * Get the FPC service
     */
    getFPCDeployer(): FPCDeployer;
    /**
     * Get the bridging service
     */
    getBridgeHandler(): FeeJuiceBridgeHandler;
    /**
     * Get the contract service (may be null if not created via factory)
     */
    getContractService(): ContractService;
    /**
     * Check if wallet is ready (always true for constructor-based initialization)
     */
    isReady(): boolean;
}
//# sourceMappingURL=FPCManager.d.ts.map