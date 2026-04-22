/**
 * L1 Withdrawer - Finalizes L2→L1 withdrawals for paylink claims
 *
 * After L1SendToEmail.claim() calls exit_to_l1_private() on the L2 bridge,
 * tokens are burned on L2 and an L2→L1 message is placed in the Aztec outbox.
 * This module waits for the block to be proven, then submits the outbox proof
 * to ObsidionTokenPortal.withdraw() to release ERC20 to the L1 recipient.
 */
import { EthAddress } from "@aztec/aztec.js/addresses";
import { type Logger } from "@aztec/foundation/log";
import type { AztecNode } from "@aztec/aztec.js/node";
import type { AztecAddress } from "@aztec/aztec.js/addresses";
import { type Address, type Chain, type Hex } from "viem";
import { Network } from "@obsidion/sdk";
import { ObsidionWalletBackend } from "@obsidion/sdk/backend";
import type { BaseAccount } from "@aztec/aztec.js/account";
import { OutboxAbi } from "@aztec/l1-artifacts/OutboxAbi";
import { TokenPortalAbi } from "@aztec/l1-artifacts/TokenPortalAbi";
import type { ExtendedViemWalletClient, ViemContract } from "@aztec/ethereum/types";
import type { EpochNumber } from "@aztec/foundation/schemas";
import type { SiblingPath } from "@aztec/foundation/trees";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
/**
 * Configuration for L1Withdrawer
 */
export interface L1WithdrawerConfig {
    /** ObsidionTokenPortal address on L1 */
    portalAddress: Address;
    /** L1 ERC20 token address */
    tokenAddress: Address;
    /** L1 Outbox contract address (from nodeInfo.l1ContractAddresses) */
    outboxAddress: Address;
    /** L1 Rollup contract address (from nodeInfo.l1ContractAddresses) */
    rollupAddress: Address;
    /** L1 RPC URL */
    l1RpcUrl: string;
    /** Relayer private key for signing L1 transactions */
    relayerPrivateKey: Hex;
    /** L1 chain */
    l1Chain: Chain;
    /** Timeout for waiting operations (in seconds) */
    timeoutSeconds?: number;
    /** Whether running in sandbox mode (enables block advancement) */
    network: Network;
    /** Fee payment method */
    feePaymentMethod?: FeePaymentMethod;
}
/**
 * Parameters for withdrawing tokens to L1
 */
export interface WithdrawParams {
    /** Block number of the claim tx that created the L2→L1 message */
    blockNumber: number;
    /** Amount of tokens to withdraw */
    amount: bigint;
    /** L1 recipient address */
    recipient: Address;
    /** L2 bridge contract address */
    l2BridgeAddress: AztecAddress;
    /** L2 claim transaction hash (needed for membership witness computation) */
    l2TxHash: Hex;
}
export interface L1Contracts {
    outbox: ViemContract<typeof OutboxAbi>;
    portal: ViemContract<typeof TokenPortalAbi>;
}
/**
 * Sentinel error for the case where the outbox message was already consumed
 * by a prior attempt and we can't recover the l1 txHash from logs. The worker
 * treats this as a soft success (mark job done, no l1TxHash) rather than a
 * failure, since the user's funds did arrive on L1.
 */
export declare class AlreadyConsumedError extends Error {
    constructor(message: string);
}
/**
 * L1 Withdrawer - Consumes L2→L1 outbox messages to release ERC20 on L1
 *
 * Usage:
 * 1. After claim() tx is checkpointed, call withdrawToL1 with the block number
 * 2. The withdrawer waits for the block to be proven
 * 3. Computes the membership witness for the L2→L1 message
 * 4. Calls ObsidionTokenPortal.withdraw() to release tokens to the recipient
 */
export declare class L1Withdrawer {
    private aztecNode;
    private wallet;
    private adminAccount;
    private config;
    private logger;
    private contracts;
    constructor(aztecNode: AztecNode, wallet: ObsidionWalletBackend, adminAccount: BaseAccount, config: L1WithdrawerConfig, logger?: Logger);
    /**
     * Wait for the L2 block to be proven.
     *
     * In sandbox mode, interleaves empty tx submission with proven block checks
     * to advance the chain state.
     */
    private waitForProvenBlock;
    /**
     * Scan the outbox for a `MessageConsumed` event matching this epoch and
     * messageHash. Returns the L1 tx hash that consumed it, or `null` if none
     * is found within the search window or the lookup fails.
     *
     * Used by the already-consumed recovery path so a successful prior withdraw
     * surfaces as `done` (with the real l1TxHash) rather than `failed`.
     * The search window is bounded to ~10k blocks to stay under eth_getLogs
     * provider limits — outbox consumption happens close in time to the submit,
     * so that's generous.
     *
     * Null return is benign: the worker falls back to `AlreadyConsumedError` →
     * marks the job `done` without an `l1TxHash`. The user's funds still
     * arrived on L1 — the only missing piece is the Etherscan link.
     */
    private findMessageConsumedTxHash;
    private getContracts;
    /**
     * Withdraws funds from the portal by consuming an L2 to L1 message. Returns once the tx is mined on L1.
     * @param amount - Amount to withdraw.
     * @param recipient - Who will receive the funds.
     * @param epochNumber - Epoch number of the message.
     * @param messageIndex - Index of the message.
     * @param siblingPath - Sibling path of the message.
     */
    withdrawFunds(amount: bigint, recipient: EthAddress, epochNumber: EpochNumber, messageIndex: bigint, siblingPath: SiblingPath<number>, extendedClient: ExtendedViemWalletClient): Promise<Hex>;
    /**
     * Finalize an L2→L1 withdrawal by consuming the outbox message on L1.
     *
     * Steps:
     * 1. Wait for the L2 block to be proven
     * 2. Get the epoch number for the checkpoint containing the block
     * 3. Compute the L2→L1 message leaf
     * 4. Compute the membership witness (sibling path)
     * 5. Call ObsidionTokenPortal.withdraw() to release ERC20 to recipient
     *
     * @param params - Withdrawal parameters
     * @returns L1 transaction hash
     */
    withdrawToL1(params: WithdrawParams): Promise<Hex>;
}
//# sourceMappingURL=L1Withdrawer.d.ts.map