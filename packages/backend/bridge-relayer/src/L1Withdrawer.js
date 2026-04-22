/**
 * L1 Withdrawer - Finalizes L2→L1 withdrawals for paylink claims
 *
 * After L1SendToEmail.claim() calls exit_to_l1_private() on the L2 bridge,
 * tokens are burned on L2 and an L2→L1 message is placed in the Aztec outbox.
 * This module waits for the block to be proven, then submits the outbox proof
 * to ObsidionTokenPortal.withdraw() to release ERC20 to the L1 recipient.
 */
import { EthAddress } from "@aztec/aztec.js/addresses";
import { createLogger } from "@aztec/foundation/log";
import { computeL2ToL1MembershipWitness, getL2ToL1MessageLeafId } from "@aztec/stdlib/messaging";
import { TxHash } from "@aztec/stdlib/tx";
import { L1TokenPortalManager } from "@aztec/aztec.js/ethereum";
import { createExtendedL1Client } from "@aztec/ethereum/client";
import { getContract } from "viem";
import { sendEmptyTxs, Network } from "@obsidion/sdk";
import { OutboxAbi } from "@aztec/l1-artifacts/OutboxAbi";
import { TokenPortalAbi } from "@aztec/l1-artifacts/TokenPortalAbi";
/**
 * Sentinel error for the case where the outbox message was already consumed
 * by a prior attempt and we can't recover the l1 txHash from logs. The worker
 * treats this as a soft success (mark job done, no l1TxHash) rather than a
 * failure, since the user's funds did arrive on L1.
 */
export class AlreadyConsumedError extends Error {
    constructor(message) {
        super(message);
        this.name = "AlreadyConsumedError";
    }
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
export class L1Withdrawer {
    aztecNode;
    wallet;
    adminAccount;
    config;
    logger;
    contracts;
    constructor(aztecNode, wallet, adminAccount, config, logger) {
        this.aztecNode = aztecNode;
        this.wallet = wallet;
        this.adminAccount = adminAccount;
        this.config = {
            ...config,
            timeoutSeconds: config.timeoutSeconds ?? 300,
            network: config.network,
        };
        this.logger = logger ?? createLogger("L1Withdrawer");
    }
    /**
     * Wait for the L2 block to be proven.
     *
     * In sandbox mode, interleaves empty tx submission with proven block checks
     * to advance the chain state.
     */
    async waitForProvenBlock(blockNumber) {
        this.logger.info(`Waiting for block ${blockNumber} to be proven...`);
        // Proven-block waits regularly span 20–40 minutes in production. A single
        // transient 5xx from the Aztec node should not abort the whole job —
        // retry-per-attempt with a small consecutive-failure cap instead.
        const MAX_CONSECUTIVE_NODE_ERRORS = 3;
        let consecutiveErrors = 0;
        const tryGetProvenBlock = async () => {
            try {
                const n = await this.aztecNode.getProvenBlockNumber();
                consecutiveErrors = 0;
                return n;
            }
            catch (err) {
                consecutiveErrors++;
                this.logger.warn(`getProvenBlockNumber attempt failed (${consecutiveErrors}/${MAX_CONSECUTIVE_NODE_ERRORS}): ${err instanceof Error ? err.message : err}`);
                if (consecutiveErrors >= MAX_CONSECUTIVE_NODE_ERRORS) {
                    throw err;
                }
                return null;
            }
        };
        if (this.config.network === Network.SANDBOX) {
            const deadline = Date.now() + this.config.timeoutSeconds * 1000;
            while (Date.now() < deadline) {
                const provenBlock = await tryGetProvenBlock();
                if (provenBlock !== null) {
                    this.logger.info(`Proven block: ${provenBlock}, waiting for: ${blockNumber}`);
                    if (provenBlock >= blockNumber) {
                        this.logger.info(`Block ${blockNumber} is now proven`);
                        return;
                    }
                }
                // Advance the chain by sending empty txs
                this.logger.info("Sandbox mode: sending empty txs to advance blocks");
                await sendEmptyTxs(this.wallet, this.adminAccount, 2, this.config.feePaymentMethod);
            }
            throw new Error(`Timed out waiting for block ${blockNumber} to be proven`);
        }
        // Production mode: poll until proven
        const deadline = Date.now() + this.config.timeoutSeconds * 1000;
        while (Date.now() < deadline) {
            const provenBlock = await tryGetProvenBlock();
            if (provenBlock !== null) {
                if (provenBlock >= blockNumber) {
                    this.logger.info(`Block ${blockNumber} is now proven`);
                    return;
                }
                this.logger.debug(`Proven block: ${provenBlock}, waiting for: ${blockNumber}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 5000));
        }
        throw new Error(`Timed out waiting for block ${blockNumber} to be proven`);
    }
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
    async findMessageConsumedTxHash(extendedClient, epoch, messageHash) {
        try {
            const latest = await extendedClient.getBlockNumber();
            const SEARCH_WINDOW = 10000n;
            const fromBlock = latest > SEARCH_WINDOW ? latest - SEARCH_WINDOW : 0n;
            const logs = await extendedClient.getContractEvents({
                address: this.config.outboxAddress,
                abi: OutboxAbi,
                eventName: "MessageConsumed",
                args: { epoch, messageHash },
                fromBlock,
                toBlock: latest,
            });
            const hit = logs[0];
            return hit?.transactionHash ?? null;
        }
        catch (err) {
            this.logger.warn(`findMessageConsumedTxHash failed: ${err instanceof Error ? err.message : err}`);
            return null;
        }
    }
    async getContracts(extendedClient) {
        if (this.contracts) {
            return this.contracts;
        }
        this.contracts = {
            outbox: getContract({
                address: this.config.outboxAddress,
                abi: OutboxAbi,
                client: extendedClient,
            }),
            portal: getContract({
                address: this.config.portalAddress,
                abi: TokenPortalAbi,
                client: extendedClient,
            }),
        };
        return this.contracts;
    }
    /**
     * Withdraws funds from the portal by consuming an L2 to L1 message. Returns once the tx is mined on L1.
     * @param amount - Amount to withdraw.
     * @param recipient - Who will receive the funds.
     * @param epochNumber - Epoch number of the message.
     * @param messageIndex - Index of the message.
     * @param siblingPath - Sibling path of the message.
     */
    async withdrawFunds(amount, recipient, epochNumber, messageIndex, siblingPath, extendedClient) {
        this.logger.info(`Sending L1 tx to consume message at epoch ${epochNumber} index ${messageIndex} to withdraw ${amount}`);
        if (!this.contracts) {
            this.contracts = await this.getContracts(extendedClient);
        }
        const messageLeafId = getL2ToL1MessageLeafId({ leafIndex: messageIndex, siblingPath });
        const isConsumedBefore = await this.contracts.outbox.read.hasMessageBeenConsumedAtEpoch([
            BigInt(epochNumber),
            messageLeafId,
        ]);
        if (isConsumedBefore) {
            // A previous withdraw attempt already consumed this message — the
            // withdrawal succeeded. Resolve the tx hash from the MessageConsumed
            // event so the client bubble shows "done" with a working Etherscan
            // link, rather than `failed`. If event lookup fails (log compaction,
            // RPC issue), fall back to surfacing a distinct "already-consumed"
            // sentinel so the job worker marks it done with no tx hash.
            this.logger.info(`L2→L1 message at epoch ${epochNumber} index ${messageIndex} already consumed; recovering l1 txHash`);
            // messageLeafId is a bigint; convert to the 32-byte hex the event log
            // uses. Pad to 64 nibbles so the topic filter matches.
            const messageHashHex = `0x${messageLeafId.toString(16).padStart(64, "0")}`;
            const priorTxHash = await this.findMessageConsumedTxHash(extendedClient, BigInt(epochNumber), messageHashHex);
            if (priorTxHash) {
                return priorTxHash;
            }
            // Last resort: throw a distinguishable error so the worker can decide
            // whether to mark the job done without an l1TxHash.
            throw new AlreadyConsumedError(`L2→L1 message at epoch ${epochNumber} index ${messageIndex} already consumed (prior tx hash unavailable)`);
        }
        // Call function on L1 contract to consume the message
        const { request: withdrawRequest } = await this.contracts.portal.simulate.withdraw([
            recipient.toString(),
            amount,
            false,
            BigInt(epochNumber),
            messageIndex,
            siblingPath.toBufferArray().map((buf) => `0x${buf.toString("hex")}`),
        ]);
        // Hard timeout on the L1 receipt wait so a stuck RPC can't park a worker
        // slot indefinitely. The 180s budget covers the block-time window plus a
        // few retries; anything longer is a stuck mempool and a human-visible
        // incident worth surfacing.
        const RECEIPT_TIMEOUT_MS = 180_000;
        const txHashSent = await extendedClient.writeContract(withdrawRequest);
        const txReceipt = await extendedClient.waitForTransactionReceipt({
            hash: txHashSent,
            timeout: RECEIPT_TIMEOUT_MS,
        });
        const txHash = txReceipt.transactionHash;
        const isConsumedAfter = await this.contracts.outbox.read.hasMessageBeenConsumedAtEpoch([
            BigInt(epochNumber),
            messageLeafId,
        ]);
        if (!isConsumedAfter) {
            throw new Error(`L2 to L1 message at epoch ${epochNumber} index ${messageIndex} height ${siblingPath.pathSize} not consumed after withdrawal`);
        }
        return txHash;
    }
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
    async withdrawToL1(params) {
        this.logger.info(`Finalizing L2→L1 withdrawal`);
        this.logger.info(`  Block: ${params.blockNumber}`);
        this.logger.info(`  Amount: ${params.amount}`);
        this.logger.info(`  Recipient: ${params.recipient}`);
        this.logger.info(`  L2 Bridge: ${params.l2BridgeAddress.toString()}`);
        // Step 1: Wait for the block to be proven
        await this.waitForProvenBlock(params.blockNumber);
        // Step 2: Create L1 client for portal operations
        const extendedClient = createExtendedL1Client([this.config.l1RpcUrl], this.config.relayerPrivateKey, this.config.l1Chain);
        // Step 3: Compute the L2→L1 message leaf
        const portalManager = new L1TokenPortalManager(EthAddress.fromString(this.config.portalAddress), EthAddress.fromString(this.config.tokenAddress), undefined, // no handler (faucet) address
        EthAddress.fromString(this.config.outboxAddress), extendedClient, this.logger);
        const leaf = await portalManager.getL2ToL1MessageLeaf(params.amount, EthAddress.fromString(params.recipient), params.l2BridgeAddress, EthAddress.ZERO);
        this.logger.info(`  Message leaf: ${leaf.toString()}`);
        // Step 4: Compute membership witness using txHash
        const txHash = TxHash.fromString(params.l2TxHash);
        const witness = await computeL2ToL1MembershipWitness(this.aztecNode, leaf, txHash);
        if (!witness) {
            throw new Error(`L2→L1 message not found. ` +
                `Leaf: ${leaf.toString()}, TxHash: ${params.l2TxHash}, Block: ${params.blockNumber}`);
        }
        this.logger.info(`  Leaf index: ${witness.leafIndex}, Epoch: ${witness.epochNumber}`);
        // Step 5: Call portal.withdraw() inline (mirrors L1TokenPortalManager.withdrawFunds)
        // so we can capture the tx hash that withdrawFunds discards.
        const l1txHash = await this.withdrawFunds(params.amount, EthAddress.fromString(params.recipient), witness.epochNumber, witness.leafIndex, witness.siblingPath, extendedClient);
        return l1txHash;
    }
}
//# sourceMappingURL=L1Withdrawer.js.map