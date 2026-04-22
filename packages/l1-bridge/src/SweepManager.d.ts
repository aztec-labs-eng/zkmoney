/**
 * SweepManager - Manages CREATE2 stealth deposit addresses and sweeps
 *
 * Orchestrates the stealth CREATE2 deposit flow:
 *
 * 1. Compute stealth deposit address (off-chain, no tx needed)
 * 2. User sends tokens to the address
 * 3. Relayer deploys via factory (constructor auto-sweeps)
 *
 * No setup transaction is needed — the deposit address is purely computed.
 */
import { type Chain, Hex } from "viem";
import { Address } from "viem/accounts";
import { AztecAddress } from "@aztec/aztec.js/addresses";
/**
 * Configuration for the SweepManager
 */
export interface SweepManagerConfig {
    /** L1 RPC URL */
    l1RpcUrl: string;
    /** L1 chain ID */
    chainId: bigint;
    /** StealthDepositFactory address */
    factoryAddress: Address;
    /** TokenPortal address */
    portalAddress: Address;
    /** ERC20 token address */
    tokenAddress: Address;
    /** L2 bridge contract address */
    l2BridgeAddress: AztecAddress;
    /**
     * Block window size for historical log scans (eth_getLogs).
     * Alchemy free tier caps at 10. Paid tiers / self-hosted nodes can use
     * much larger values (1000-10000) and complete scans in a few requests.
     * Default: 10.
     */
    logScanChunkBlocks?: number;
    /**
     * How many blocks back from "latest" to scan when recovering a historical
     * DepositToAztec event. Bound on the worst-case scan effort. Sepolia at
     * 12s blocks ≈ 7200 blocks/day, so 100k ≈ ~2 weeks of history.
     * Default: 100_000.
     */
    logScanLookbackBlocks?: number;
}
/**
 * Result of a stealth sweep operation
 */
export interface StealthSweepResult {
    /** Amount swept */
    amount: bigint;
    /** The recipientHash used */
    recipientHash: Hex;
    /** L1→L2 message leaf index (needed for L2 claim) */
    messageLeafIndex: bigint;
    /** The message key emitted by the inbox */
    messageKey: Hex;
    /** Transaction hash of the deploy/sweep tx */
    txHash: Hex;
    /** Deployed StealthDeposit address */
    depositAddress?: Address;
}
export declare class SweepManager {
    private config;
    private relayerClient;
    private relayerAccount;
    private relayerChain;
    private publicClient;
    private stealthDepositBytecode;
    l2BridgeAddress: AztecAddress | null;
    constructor(config: SweepManagerConfig);
    /**
     * Set the relayer account for submitting transactions
     */
    setRelayer(privateKey: Hex, chain: Chain): void;
    /**
     * Update the L2 bridge address after deployment
     */
    setL2BridgeAddress(l2BridgeAddress: AztecAddress): void;
    /**
     * Get the stealth deposit address for given parameters.
     *
     * This is computed entirely off-chain — no transaction needed.
     *
     * @param recipientHash The stealth recipient hash
     * @param refundAddress The sender's refund address
     * @returns The deterministic deposit address
     */
    getStealthDepositAddress(recipientHash: Hex, refundAddress: Address): Address;
    /**
     * Deploy the StealthDeposit contract via factory, atomically sweeping
     * tokens to the portal.
     *
     * @param salt The deterministic salt
     * @param recipientHash The recipient hash for the L2 claim
     * @param refundAddress The sender's refund address
     * @returns Sweep result with messageLeafIndex for L2 claim
     */
    submitSweep(salt: Hex, recipientHash: Hex, refundAddress: Address): Promise<StealthSweepResult>;
    /**
     * Check whether a contract has already been deployed at the given CREATE2
     * address. Used by the recovery path to distinguish "deploy reverted because
     * the address already has bytecode" from any other revert reason.
     */
    isAlreadyDeployed(depositAddress: Address): Promise<boolean>;
    /**
     * Recover the historical DepositToAztec event for a recipientHash by
     * scanning the portal's past logs. Used when factory.deploy reverts because
     * the StealthDeposit was already deployed in a previous attempt — the
     * funds are already bridged on L1, we just need to find the message leaf
     * index so we can run the L2 claim.
     *
     * Walks **backward from the latest block** in fixed-size windows because
     * Alchemy's free tier caps eth_getLogs at a 10-block range. Paid tiers can
     * configure a larger chunk via SweepManagerConfig.logScanChunkBlocks. The
     * scan stops as soon as a matching event is found, so a recent deposit
     * (the common case) finishes in 1-2 requests rather than scanning the
     * full lookback window.
     *
     * recipientHash is indexed on the portal event, so each chunk's filter is
     * precise — no extra deserialization cost.
     *
     * Throws if no matching event is found within the lookback window, which
     * would mean the address has code at it but the constructor never reached
     * the portal — a state we shouldn't see in practice.
     */
    findHistoricalDepositEvent(recipientHash: Hex): Promise<StealthSweepResult>;
    /**
     * Check the ERC20 balance of a deposit address
     */
    getDepositBalance(address: Address): Promise<bigint>;
    /**
     * Load and cache the StealthDeposit bytecode
     */
    private getStealthDepositBytecode;
}
//# sourceMappingURL=SweepManager.d.ts.map