/**
 * SweepPoller — Background balance checker for generated stealth addresses.
 *
 * Follows the RefundScheduler pattern (setInterval + isRunning concurrency guard).
 * On each tick: iterate all pending addresses, check ERC20 balanceOf,
 * and call the bridge-relayer's /sweep-stealth when funded.
 */
import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js";
import type { GatewayConfig } from "../utils/config.js";
export declare class SweepPoller {
    private intervalHandle;
    private reconcileHandle;
    private isRunning;
    private isReconciling;
    private publicClient;
    private config;
    private store;
    constructor(config: GatewayConfig, store: IStealthAddressStore);
    start(): void;
    stop(): void;
    private tick;
    /**
     * Reconcile loop — scans every record currently in the sweeping state and
     * decides whether the relayer is still working on it. The relayer's job
     * queue is in-memory only, so a relayer restart silently drops every
     * historical jobId. This loop is what unsticks deposits in that case.
     *
     * Resets a record back to pending (via store.resetForRetry)
     * when EITHER:
     *   - The relayer returns 404 for our stored jobId (provably lost), OR
     *   - The record has been in sweeping for longer than sweepStaleAfterMs
     *     (covers slow / unresponsive relayer). The age cap protects against
     *     a permanently stuck job in cases where we can't tell from the
     *     relayer response what's wrong.
     *
     * After resetting we **directly call triggerSweep again** rather than
     * waiting for the next tick() — by the time we're recovering, the funds
     * have usually already been moved off the deposit address (the prior
     * crashed sweep may have actually completed on-chain), so the balance
     * check in tick() would never re-fire. The relayer's BridgeService now
     * detects the "already deployed" case and recovers via portal logs.
     *
     * After MAX_RETRIES resets the record transitions to terminal "failed"
     * instead of looping forever.
     */
    private tickReconcile;
    private checkBalance;
    /**
     * Scan the USDC token contract for the most recent Transfer event landing
     * at the given stealth address, and persist (txHash, from, value) on the
     * StealthAddressRecord. Idempotent — `setFundingDetails` ignores subsequent
     * calls once the fields are populated. Non-fatal — failures are logged
     * and the sweep proceeds without funding metadata.
     *
     * Called from tick() when balance > 0 is first detected, BEFORE the sweep
     * fires. Once the StealthDeposit contract sweeps the balance, the funds
     * are gone and we can't recover the sender's address from a state read.
     */
    private captureFundingDetails;
    private triggerSweep;
}
//# sourceMappingURL=SweepPoller.d.ts.map