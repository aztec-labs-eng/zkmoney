/**
 * Shared job worker functions for sweep and withdraw operations.
 *
 * These are used by both the route handlers (new jobs) and
 * recoverIncompleteJobs (restarted jobs) to avoid duplicating
 * the orchestration logic.
 */
import type { JobQueue } from "./JobQueue.js";
import type { SweepJobParams, WithdrawJobParams } from "./JobQueue.js";
import type { BridgeService } from "./BridgeService.js";
import type { IRelayerStore } from "./db/IRelayerStore.js";
import type { Hex } from "viem";
import type { Address } from "viem/accounts";
export interface SweepJobResult {
    sweepTxHash: Hex;
    claimTxHash: Hex | null;
    claimAlreadyNullified: boolean;
    amount: string;
    depositAddress: Address | undefined;
}
export interface WithdrawJobResult {
    recipient: Address;
    amount: string;
    /**
     * L1 tx hash of the consumed portal.withdraw() call. Optional because the
     * already-consumed recovery path (a prior attempt succeeded but we couldn't
     * recover its tx hash from logs) still surfaces `done` — without the
     * Etherscan link.
     */
    txHash?: Hex;
}
/**
 * Creates the async worker function for a sweep job.
 * Call `queue.enqueue(jobId, createSweepWorker(...))` to schedule it.
 */
export declare function createSweepWorker(jobId: string, params: SweepJobParams, bridgeService: BridgeService, store: IRelayerStore, queue: JobQueue, feePaymentMethod?: any): () => Promise<SweepJobResult>;
/**
 * Creates the async worker function for a withdraw job.
 * Call `queue.enqueue(jobId, createWithdrawWorker(...))` to schedule it.
 */
export declare function createWithdrawWorker(params: WithdrawJobParams, bridgeService: BridgeService): () => Promise<WithdrawJobResult>;
//# sourceMappingURL=jobWorkers.d.ts.map