/**
 * Generic async job queue with bounded concurrency.
 *
 * Enqueue a job function by ID. Up to `concurrency` jobs run at once.
 * Each worker picks up pending jobs and runs them sequentially within
 * its slot; workers are pure async (no threads).
 */
import type { Address, Hex } from "viem";
import type { IRelayerStore } from "./db/IRelayerStore.js";
export type JobStatus = "pending" | "running" | "done" | "failed";
/**
 * Sub-phase for sweep jobs while status === "running".
 * - "sweeping": L1 CREATE2 deploy + portal deposit in flight
 * - "claiming": L1 done, waiting for L1→L2 message + L2 claim_private
 */
export type JobPhase = "sweeping" | "claiming" | "mining";
/**
 * Typed parameters for a stealth CREATE2 sweep+claim job.
 */
export interface SweepJobParams {
    /** CREATE2 salt used to derive the stealth deposit address */
    salt: Hex;
    /** Recipient hash from the stealth deposit scheme */
    recipientHash: Hex;
    /** L1 refund address for failed sweeps */
    refundAddress: Address;
    /** L2 recipient address (Aztec) as a string */
    recipient: string;
    /** ECDH shared secret for stealth verification */
    sharedSecret: Hex;
    /** Stealth tag */
    stealthTag: Hex;
    /** Deposit nonce (as string to survive JSON round-trip) */
    nonce: string;
}
/**
 * Typed parameters for an L2→L1 withdrawal finalization job.
 */
export interface WithdrawJobParams {
    /** L2 block number containing the exit_to_l1_private tx */
    blockNumber: number;
    /** Amount to withdraw (as string to survive JSON round-trip) */
    amount: string;
    /** L1 recipient address */
    recipient: Address;
    /** L2 claim transaction hash */
    l2TxHash: Hex;
}
export type JobParams = SweepJobParams | WithdrawJobParams;
export interface Job {
    id: string;
    type: "sweep" | "withdraw";
    status: JobStatus;
    phase?: JobPhase;
    params: JobParams;
    result?: unknown;
    error?: string;
    createdAt: number;
    updatedAt: number;
}
export declare class JobQueue {
    private jobs;
    private queue;
    private activeWorkers;
    private readonly concurrency;
    private readonly logger;
    private readonly store;
    constructor(concurrency: number, store: IRelayerStore);
    /**
     * Register a job record and enqueue a function to run for it.
     * The job must already be added via addJob() before calling this.
     */
    enqueue(id: string, fn: () => Promise<unknown>): void;
    private runWhenReady;
    /** Add a job record to the store (before enqueuing). */
    addJob(job: Job): void;
    getJob(id: string): Job | undefined;
    listJobs(): Job[];
    /** Number of jobs currently executing. Used for graceful shutdown. */
    get runningCount(): number;
}
//# sourceMappingURL=JobQueue.d.ts.map