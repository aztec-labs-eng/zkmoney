/**
 * L2 Claimer - Handles L2 claim operations for bridged tokens
 *
 * This module waits for L1→L2 messages to be consumable and then
 * executes the claim on L2 to mint tokens to the recipient.
 */
import { AztecAddress } from "@aztec/aztec.js/addresses";
import { TxReceipt } from "@aztec/stdlib/tx";
import { Network } from "@obsidion/sdk";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import type { ContractArtifact } from "@aztec/stdlib/abi";
import type { FeePaymentMethod } from "@aztec/aztec.js/fee";
import type { BaseAccount } from "@aztec/aztec.js/account";
import type { Address, Hex } from "viem";
/**
 * Configuration for L2Claimer
 */
export interface L2ClaimerConfig {
    /** L2 token bridge contract address */
    bridgeAddress: AztecAddress;
    /** L2 token bridge contract artifact */
    bridgeArtifact: ContractArtifact;
    /** L2 token contract address */
    tokenAddress: AztecAddress;
    /** L1 portal address */
    portalAddress: Address;
    /** L1 chain ID */
    l1ChainId: bigint;
    /** Timeout for waiting operations (in seconds) */
    timeoutSeconds?: number;
    /** Network type */
    network: Network;
    /** Fee payment method */
    feePaymentMethod?: FeePaymentMethod;
}
/**
 * Parameters for claiming tokens on L2
 */
export interface ClaimParams {
    /** L2 recipient address */
    recipient: AztecAddress;
    /** Amount to claim */
    amount: bigint;
    /** ECDH shared secret for stealth verification */
    sharedSecret: Hex;
    /** Stealth tag */
    stealthTag: Hex;
    /** Deposit nonce */
    nonce: bigint;
    /** L1→L2 message leaf index from sweep result */
    messageLeafIndex: bigint;
    /** Recipient hash from L1 sweep (used to compute message hash) */
    recipientHash: Hex;
}
/**
 * L2 Claimer - Waits for L1→L2 messages and executes claims
 */
export declare class L2Claimer {
    private wallet;
    private adminAccount;
    private config;
    private logger;
    private bridgeContract?;
    constructor(wallet: ObsidionWalletBackend, adminAccount: BaseAccount, config: L2ClaimerConfig);
    private getBridgeContract;
    private computeMessageHash;
    /**
     * Wait for L1→L2 message to be consumable.
     *
     * In sandbox mode, interleaves block advancement with readiness checks.
     */
    waitForMessageConsumable(params: ClaimParams): Promise<void>;
    /**
     * Claim bridged tokens to private balance via stealth claim.
     *
     * Retries up to MAX_CLAIM_ATTEMPTS times with exponential fee escalation
     * on nullifier conflicts (mempool already has a competing tx) or timeouts
     * (tx submitted but not included within PER_ATTEMPT_TIMEOUT_MS).
     */
    claimPrivate(params: ClaimParams, feePaymentMethod?: FeePaymentMethod): Promise<TxReceipt>;
}
//# sourceMappingURL=L2Claimer.d.ts.map