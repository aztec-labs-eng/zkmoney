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
import { createWalletClient, createPublicClient, http, parseEventLogs, } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { computeSalt, computeDepositAddress, loadStealthDepositBytecode } from "./create2.js";
import { StealthDepositFactoryAbi, ObsidionTokenPortalAbi } from "./contracts/index.js";
import { BALANCE_OF_ABI, DEPOSIT_TO_AZTEC_EVENT } from "./constants.js";
/** Timeout for the writeContract RPC call itself (60s). */
const WRITE_CONTRACT_TIMEOUT_MS = 60_000;
/** Timeout for waiting on the deploy tx receipt (5 minutes). */
const WAIT_FOR_RECEIPT_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * Wrap a promise with a hard timeout that rejects with a labeled error.
 * Used to bound RPC calls that have no built-in cap so a stuck call surfaces
 * as a normal job failure instead of an indefinite hang.
 */
function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error(`${label} timed out after ${ms}ms`));
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer)
            clearTimeout(timer);
    });
}
const DEFAULT_LOG_SCAN_CHUNK_BLOCKS = 10;
const DEFAULT_LOG_SCAN_LOOKBACK_BLOCKS = 100_000;
export class SweepManager {
    config;
    relayerClient = null;
    relayerAccount = null;
    relayerChain = null;
    publicClient;
    stealthDepositBytecode = null;
    l2BridgeAddress = null;
    constructor(config) {
        this.config = config;
        this.publicClient = createPublicClient({
            transport: http(config.l1RpcUrl),
        });
    }
    /**
     * Set the relayer account for submitting transactions
     */
    setRelayer(privateKey, chain) {
        const account = privateKeyToAccount(privateKey);
        this.relayerAccount = account;
        this.relayerChain = chain;
        this.relayerClient = createWalletClient({
            account,
            chain,
            transport: http(this.config.l1RpcUrl),
        });
    }
    /**
     * Update the L2 bridge address after deployment
     */
    setL2BridgeAddress(l2BridgeAddress) {
        this.config.l2BridgeAddress = l2BridgeAddress;
    }
    /**
     * Get the stealth deposit address for given parameters.
     *
     * This is computed entirely off-chain — no transaction needed.
     *
     * @param recipientHash The stealth recipient hash
     * @param refundAddress The sender's refund address
     * @returns The deterministic deposit address
     */
    getStealthDepositAddress(recipientHash, refundAddress) {
        const bytecode = this.getStealthDepositBytecode();
        const salt = computeSalt(recipientHash, refundAddress, this.config.tokenAddress);
        return computeDepositAddress(this.config.factoryAddress, salt, recipientHash, refundAddress, this.config.tokenAddress, this.config.portalAddress, bytecode);
    }
    /**
     * Deploy the StealthDeposit contract via factory, atomically sweeping
     * tokens to the portal.
     *
     * @param salt The deterministic salt
     * @param recipientHash The recipient hash for the L2 claim
     * @param refundAddress The sender's refund address
     * @returns Sweep result with messageLeafIndex for L2 claim
     */
    async submitSweep(salt, recipientHash, refundAddress) {
        if (!this.relayerClient || !this.relayerAccount || !this.relayerChain) {
            throw new Error("Relayer not configured");
        }
        // Call factory.deploy. Wrapped in a timeout because viem's writeContract
        // has no built-in cap and a slow / flaky RPC can leave the call pending
        // indefinitely with no error logs.
        const txHash = await withTimeout(this.relayerClient.writeContract({
            address: this.config.factoryAddress,
            abi: StealthDepositFactoryAbi,
            functionName: "deploy",
            args: [
                salt,
                recipientHash,
                refundAddress,
                this.config.tokenAddress,
                this.config.portalAddress,
            ],
            account: this.relayerAccount,
            chain: this.relayerChain,
        }), WRITE_CONTRACT_TIMEOUT_MS, "factory.deploy writeContract");
        // Hard-cap the receipt poll. Without this, a tx that gets dropped from
        // the mempool (e.g. nonce conflict, replacement) makes
        // waitForTransactionReceipt poll forever and the entire job stalls
        // silently — exactly what we hit on the local relayer.
        const receipt = await this.publicClient.waitForTransactionReceipt({
            hash: txHash,
            timeout: WAIT_FOR_RECEIPT_TIMEOUT_MS,
        });
        if (receipt.status !== "success") {
            throw new Error(`Stealth sweep failed: ${txHash}`);
        }
        // Parse DepositToAztec event from the portal
        const portalLogs = parseEventLogs({
            abi: ObsidionTokenPortalAbi,
            logs: receipt.logs,
            eventName: "DepositToAztec",
        });
        if (portalLogs.length === 0) {
            throw new Error("DepositToAztec event not found — deposit may have had zero balance");
        }
        const event = portalLogs[0];
        // Parse the deployed address from factory event
        const factoryLogs = parseEventLogs({
            abi: StealthDepositFactoryAbi,
            logs: receipt.logs,
            eventName: "StealthDepositDeployed",
        });
        const depositAddress = factoryLogs.length > 0
            ? factoryLogs[0].args.depositAddress
            : "0x0000000000000000000000000000000000000000";
        return {
            depositAddress,
            amount: event.args.amount,
            recipientHash: event.args.recipientHash,
            messageLeafIndex: event.args.index,
            messageKey: event.args.key,
            txHash,
        };
    }
    /**
     * Check whether a contract has already been deployed at the given CREATE2
     * address. Used by the recovery path to distinguish "deploy reverted because
     * the address already has bytecode" from any other revert reason.
     */
    async isAlreadyDeployed(depositAddress) {
        const code = await this.publicClient.getCode({ address: depositAddress });
        return code !== undefined && code !== "0x";
    }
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
    async findHistoricalDepositEvent(recipientHash) {
        const chunkSize = BigInt(this.config.logScanChunkBlocks ?? DEFAULT_LOG_SCAN_CHUNK_BLOCKS);
        const lookback = BigInt(this.config.logScanLookbackBlocks ?? DEFAULT_LOG_SCAN_LOOKBACK_BLOCKS);
        const latestBlock = await this.publicClient.getBlockNumber();
        const minBlock = latestBlock > lookback ? latestBlock - lookback : 0n;
        console.log(`[SweepManager] Scanning portal ${this.config.portalAddress} for DepositToAztec(recipientHash=${recipientHash}) in blocks [${minBlock}..${latestBlock}], chunk=${chunkSize}`);
        let toBlock = latestBlock;
        let chunksScanned = 0;
        while (toBlock >= minBlock) {
            const fromBlock = toBlock >= chunkSize - 1n ? toBlock - (chunkSize - 1n) : 0n;
            const clampedFrom = fromBlock < minBlock ? minBlock : fromBlock;
            try {
                const logs = await this.publicClient.getLogs({
                    address: this.config.portalAddress,
                    event: DEPOSIT_TO_AZTEC_EVENT,
                    args: { recipientHash },
                    fromBlock: clampedFrom,
                    toBlock,
                });
                chunksScanned++;
                if (logs.length > 0) {
                    // Take the most recent matching event in this window. The window
                    // is small enough that there's typically only one anyway.
                    const event = logs[logs.length - 1];
                    const args = event.args;
                    console.log(`[SweepManager] Found DepositToAztec for ${recipientHash} at block ${event.blockNumber} after ${chunksScanned} chunk(s) — amount=${args.amount}, leafIndex=${args.index}`);
                    return {
                        amount: args.amount,
                        recipientHash: args.recipientHash,
                        messageLeafIndex: args.index,
                        messageKey: args.key,
                        txHash: event.transactionHash,
                    };
                }
            }
            catch (err) {
                // RPC errors on a single chunk shouldn't kill the whole scan — log
                // and skip past the offending window so we make forward progress.
                console.warn(`[SweepManager] Chunk [${clampedFrom}..${toBlock}] failed:`, err instanceof Error ? err.message : String(err));
            }
            // Walk backward. Special-case the bottom of the range so we don't
            // underflow on the bigint subtraction.
            if (clampedFrom === 0n || clampedFrom === minBlock)
                break;
            toBlock = clampedFrom - 1n;
        }
        throw new Error(`No historical DepositToAztec event found for recipientHash ${recipientHash} in blocks [${minBlock}..${latestBlock}] (${chunksScanned} chunks scanned)`);
    }
    /**
     * Check the ERC20 balance of a deposit address
     */
    async getDepositBalance(address) {
        const balance = await this.publicClient.readContract({
            address: this.config.tokenAddress,
            abi: BALANCE_OF_ABI,
            functionName: "balanceOf",
            args: [address],
        });
        return balance;
    }
    /**
     * Load and cache the StealthDeposit bytecode
     */
    getStealthDepositBytecode() {
        if (!this.stealthDepositBytecode) {
            this.stealthDepositBytecode = loadStealthDepositBytecode();
        }
        return this.stealthDepositBytecode;
    }
}
//# sourceMappingURL=SweepManager.js.map