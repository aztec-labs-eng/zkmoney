import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Fr } from "@aztec/aztec.js/fields";
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice";
import { ExtendedViemWalletClient } from "@aztec/ethereum/types";
import { Account, BaseAccount } from "@aztec/aztec.js/account";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { GasSettings } from "@aztec/stdlib/gas";
import { SendInteractionOptions } from "@aztec/aztec.js/contracts";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
/**
 * Result of bridging fee juice from L1 to L2
 */
export interface BridgeResult {
    /** Amount claimed on L2 */
    claimAmount: bigint;
    /** Secret for claiming */
    claimSecret: Fr;
    /** Message hash on L1 */
    messageHash: string;
    /** Message leaf index */
    messageLeafIndex: bigint;
}
/**
 * Options for creating fee payment method with claim
 */
export interface FeePaymentWithClaimOptions {
    /** Sender address */
    sender: AztecAddress;
    /** Bridge result containing claim info */
    bridgeResult: BridgeResult;
    /** Custom gas settings */
    gasSettings?: GasSettings;
}
/**
 * Handler for bridging fee juice from L1 to L2
 * Simplifies the process of:
 * 1. Setting up L1 clients
 * 2. Bridging tokens from L1
 * 3. Waiting for L1->L2 messages
 * 4. Claiming on L2
 *
 * This class is intended for backend/admin use only.
 */
export declare class FeeJuiceBridgeHandler {
    private wallet;
    private l1Client;
    private l1RpcUrl;
    private chainId;
    private portalManager?;
    private feeJuiceContract?;
    private logger;
    constructor(wallet: ObsidionWalletBackend, l1Client: ExtendedViemWalletClient, l1RpcUrl: string, chainId: number);
    /**
     * Create L1 client from mnemonic
     *
     * @param mnemonic - BIP39 mnemonic
     * @param addressIndex - HD wallet address index
     * @param l1RpcUrl - L1 RPC URL
     * @param chainId - L1 chain ID
     * @returns Extended L1 client
     *
     * @example
     * const l1Client = FeeJuiceBridgingService.createL1ClientFromMnemonic(
     *   "test test test test test test test test test test test junk",
     *   0,
     *   "http://localhost:8545",
     *   31337
     * )
     */
    static createL1ClientFromMnemonic(mnemonic: string, addressIndex: number, l1RpcUrl: string, chainId: number): ExtendedViemWalletClient;
    /**
     * Create L1 client from private key
     *
     * @param privateKey - Private key as hex string
     * @param l1RpcUrl - L1 RPC URL
     * @param chainId - L1 chain ID
     * @returns Extended L1 client
     */
    static createL1ClientFromPrivateKey(privateKey: `0x${string}`, l1RpcUrl: string, chainId: number): ExtendedViemWalletClient;
    /**
     * Initialize the portal manager and fee juice contract
     */
    private initialize;
    /**
     * Get L1 fee juice balance for the L1 client's account
     *
     * @returns L1 fee juice balance
     */
    getL1Balance(): Promise<bigint>;
    /**
     * Get the mintable amount of fee juice from L1 handler
     *
     * @returns Mintable amount
     */
    getMintableAmount(): Promise<bigint>;
    /**
     * Mint fee juice on L1 for the L1 client's account
     * NOTE: The Aztec SDK's bridgeTokensPublic `mint` param is broken (commented out),
     * so we need to manually mint before bridging
     *
     * @returns void
     */
    mintOnL1(): Promise<void>;
    /**
     * Get L2 fee juice balance for an address
     *
     * @param address - L2 address to check
     * @param from - Address to simulate from (optional)
     * @returns L2 fee juice balance
     */
    getL2Balance(address: AztecAddress, from?: AztecAddress): Promise<bigint>;
    /**
     * Bridge fee juice from L1 to L2 and return claim info
     * Does NOT automatically claim - use claim() or createFeePaymentMethodWithClaim()
     *
     * @param options - Bridge options
     * @returns Bridge result with claim info
     */
    bridge(
    /** Amount of fee juice to bridge */
    amount: bigint, 
    /** L2 recipient address */
    recipient: AztecAddress, 
    /** Whether to mint on L1 (true for local/testing) */
    mint?: boolean, 
    /** Timeout for waiting for message (default: 120s) */
    timeoutSeconds?: number, 
    /** Account to use for bridging (if different from recipient) */
    account?: Account): Promise<BridgeResult>;
    /**
     * Claim fee juice on L2 using claim info from bridge()
     *
     * @param bridgeResult - Result from bridge()
     * @param recipient - L2 recipient address
     * @param claimAddress - Account to use for claiming
     * @param noVerifyBalance - Whether to skip balance verification
     * @param feePaymentMethod - Optional fee payment method (for testnet, use existing Sponsored FPC)
     */
    claim(bridgeResult: BridgeResult, recipient: AztecAddress, claimAddress: AztecAddress, noVerifyBalance?: boolean, feePaymentMethod?: FeePaymentMethod): Promise<void>;
    /**
     * Bridge and claim in one step
     *
     * @param amount - Amount of fee juice to bridge
     * @param recipient - L2 recipient address
     * @param claimAccount - Account address to use for claiming
     * @param mint - Whether to mint on L1 (true for local/testing)
     * @param timeoutSeconds - Timeout for waiting for message
     * @param account - Account to use for bridging and claiming (optional, testing)
     * @param feePaymentMethod - Optional fee payment method for claim tx (for testnet)
     * @returns Final L2 balance
     */
    bridgeAndClaim(amount: bigint, recipient: AztecAddress, claimAccount: AztecAddress, mint?: boolean, timeoutSeconds?: number, account?: BaseAccount, feePaymentMethod?: FeePaymentMethod): Promise<bigint>;
    /**
     * Create a fee payment method that includes the claim
     * This allows claiming fee juice as part of a deployment transaction
     *
     * @param options - Fee payment options with claim
     * @returns Send interaction options
     */
    createFeePaymentMethodWithClaim(options: FeePaymentWithClaimOptions): Promise<SendInteractionOptions>;
    /**
     * Get the fee juice contract on L2
     *
     * @returns Fee juice contract
     */
    getFeeJuiceContractL2(): Promise<FeeJuiceContract>;
}
//# sourceMappingURL=FeeJuiceBridgeHandler.d.ts.map