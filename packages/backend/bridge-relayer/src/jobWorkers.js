/**
 * Shared job worker functions for sweep and withdraw operations.
 *
 * These are used by both the route handlers (new jobs) and
 * recoverIncompleteJobs (restarted jobs) to avoid duplicating
 * the orchestration logic.
 */
import { AztecAddress } from "@aztec/aztec.js/addresses";
import { AlreadyConsumedError } from "./L1Withdrawer.js";
import assert from "assert";
/**
 * Creates the async worker function for a sweep job.
 * Call `queue.enqueue(jobId, createSweepWorker(...))` to schedule it.
 */
export function createSweepWorker(jobId, params, bridgeService, store, queue, feePaymentMethod) {
    return async () => {
        const recipientAddress = AztecAddress.fromString(params.recipient);
        assert(recipientAddress.isValid, "Invalid recipient address");
        await bridgeService.registerBridgeContracts();
        const result = await bridgeService.processDeposit(params.salt, params.recipientHash, params.refundAddress, recipientAddress, {
            recipient: recipientAddress,
            sharedSecret: params.sharedSecret,
            stealthTag: params.stealthTag,
            nonce: BigInt(params.nonce),
        }, feePaymentMethod, async (phase, partialResult) => {
            const current = queue.getJob(jobId);
            if (current) {
                current.phase = phase;
                current.updatedAt = Date.now();
                if (partialResult) {
                    current.result = { ...current.result, ...partialResult };
                }
                await store.updateJob(jobId, { phase, result: current.result });
            }
        });
        return {
            sweepTxHash: result.sweep.txHash,
            claimTxHash: result.claimReceipt ? result.claimReceipt.txHash.toString() : null,
            claimAlreadyNullified: result.claimAlreadyNullified ?? false,
            amount: result.amount.toString(),
            depositAddress: result.sweep.depositAddress,
        };
    };
}
/**
 * Creates the async worker function for a withdraw job.
 * Call `queue.enqueue(jobId, createWithdrawWorker(...))` to schedule it.
 */
export function createWithdrawWorker(params, bridgeService) {
    return async () => {
        try {
            const txHash = await bridgeService.withdrawFromL1({
                blockNumber: params.blockNumber,
                amount: BigInt(params.amount),
                recipient: params.recipient,
                l2TxHash: params.l2TxHash,
            });
            return {
                recipient: params.recipient,
                amount: params.amount,
                txHash,
            };
        }
        catch (err) {
            if (err instanceof AlreadyConsumedError) {
                // Prior attempt already consumed the message — the user's funds
                // arrived on L1. Surface as `done` without an l1TxHash so the mobile
                // bubble doesn't show `failed` on a successful withdrawal.
                return {
                    recipient: params.recipient,
                    amount: params.amount,
                    txHash: undefined,
                };
            }
            throw err;
        }
    };
}
//# sourceMappingURL=jobWorkers.js.map