/**
 * SweepPoller — Background balance checker for generated stealth addresses.
 *
 * Follows the RefundScheduler pattern (setInterval + isRunning concurrency guard).
 * On each tick: iterate all pending addresses, check ERC20 balanceOf,
 * and call the bridge-relayer's /sweep-stealth when funded.
 */
import { createPublicClient, http, erc20Abi, parseAbiItem, } from "viem";
import { foundry } from "viem/chains";
export class SweepPoller {
    intervalHandle = null;
    reconcileHandle = null;
    isRunning = false;
    isReconciling = false;
    publicClient;
    config;
    store;
    constructor(config, store) {
        this.config = config;
        this.store = store;
        this.publicClient = createPublicClient({
            chain: foundry,
            transport: http(config.l1RpcUrl),
        });
    }
    start() {
        if (this.intervalHandle) {
            console.warn("[SweepPoller] Already running");
            return;
        }
        console.log(`[SweepPoller] Starting (poll: ${this.config.sweepPollInterval}ms, reconcile: ${this.config.sweepReconcileInterval}ms, stale: ${this.config.sweepStaleAfterMs}ms)`);
        this.intervalHandle = setInterval(() => this.tick(), this.config.sweepPollInterval);
        this.reconcileHandle = setInterval(() => this.tickReconcile(), this.config.sweepReconcileInterval);
        // Run both immediately on start
        this.tick();
        this.tickReconcile();
    }
    stop() {
        if (this.intervalHandle) {
            clearInterval(this.intervalHandle);
            this.intervalHandle = null;
        }
        if (this.reconcileHandle) {
            clearInterval(this.reconcileHandle);
            this.reconcileHandle = null;
        }
        console.log("[SweepPoller] Stopped");
    }
    async tick() {
        if (this.isRunning)
            return;
        this.isRunning = true;
        try {
            const pending = await this.store.getPendingAddresses();
            if (pending.length === 0)
                return;
            for (const record of pending) {
                try {
                    const balance = await this.checkBalance(record.depositAddress);
                    if (balance > 0n) {
                        console.log(`[SweepPoller] Balance detected at ${record.depositAddress}: ${balance} (user: ${record.username})`);
                        // Capture (txHash, from, value) of the funding Transfer before
                        // we sweep — once the funds are gone we can't tell who sent
                        // them, and the mobile UI wants to display the sender.
                        await this.captureFundingDetails(record.depositAddress);
                        await this.triggerSweep(record);
                    }
                }
                catch (err) {
                    console.error(`[SweepPoller] Error checking ${record.depositAddress}:`, err);
                }
            }
        }
        catch (err) {
            console.error("[SweepPoller] Tick error:", err);
        }
        finally {
            this.isRunning = false;
        }
    }
    // TODO: the relayer history is going to need to be persisted to the database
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
    async tickReconcile() {
        if (this.isReconciling)
            return;
        this.isReconciling = true;
        try {
            const sweeping = await this.store.getSweepingAddresses();
            if (sweeping.length === 0)
                return;
            for (const record of sweeping) {
                // No jobId means the main tick() never managed to dispatch — that's
                // its problem to retry, not ours.
                if (!record.sweepJobId)
                    continue;
                const ageMs = Date.now() - (record.statusUpdatedAt ?? record.createdAt);
                let lost = false;
                let jobStatus;
                try {
                    const r = await fetch(`${this.config.relayerUrl}/sweep/${record.sweepJobId}`);
                    if (r.status === 404) {
                        // Relayer process restarted and forgot the job. Definitive
                        // signal that we need to re-dispatch.
                        lost = true;
                    }
                    else if (r.ok) {
                        const body = (await r.json().catch(() => null));
                        jobStatus = body?.status;
                        if (jobStatus === "done") {
                            // Relayer has the job and it completed cleanly. The gateway
                            // record is the source of truth for `swept`, and nothing else
                            // updates it — without this branch, the reconcile loop falls
                            // through to the stale check and incorrectly retries a
                            // successfully-completed deposit (the bug we just hit:
                            // 0x720E4B21... was reset 10min after a successful sweep+claim).
                            await this.store.updateStatus(record.depositAddress, "swept");
                            console.log(`[SweepPoller] ${record.depositAddress} marked swept (job ${record.sweepJobId} done)`);
                            continue;
                        }
                        if (jobStatus === "failed") {
                            // Relayer surfaced a real failure. Drop into the retry path
                            // immediately rather than waiting for the stale timer.
                            console.warn(`[SweepPoller] Job ${record.sweepJobId} for ${record.depositAddress} failed on relayer: ${body?.error ?? "(no message)"} — resetting for retry`);
                            const result = await this.store.resetForRetry(record.depositAddress);
                            if (result === "retried") {
                                const refreshed = await this.store.getAddress(record.depositAddress);
                                if (refreshed) {
                                    try {
                                        await this.triggerSweep(refreshed);
                                    }
                                    catch (err) {
                                        console.error(`[SweepPoller] Failed to re-dispatch sweep for ${record.depositAddress}:`, err);
                                    }
                                }
                            }
                            continue;
                        }
                        // status === "pending" / "running" / unknown → still in flight,
                        // leave alone (no stale-fall-through). The age cap exists only
                        // to handle relayer outages, not still-progressing jobs.
                        continue;
                    }
                    // Other non-2xx (5xx / unreachable) → fall through to stale check
                }
                catch {
                    // Network error — fall through to stale check
                }
                const stale = ageMs > this.config.sweepStaleAfterMs;
                if (!lost && !stale)
                    continue;
                const reason = lost ? `relayer 404 (job ${record.sweepJobId})` : `stale after ${ageMs}ms`;
                console.warn(`[SweepPoller] Resetting ${record.depositAddress} — ${reason}`);
                const result = await this.store.resetForRetry(record.depositAddress);
                if (result !== "retried")
                    continue;
                // The reset cleared sweepJobId and bumped status back to pending.
                // Re-load the record and dispatch a new sweep immediately so we
                // don't depend on tick()'s balance check (which won't see funds
                // anymore if the prior attempt actually completed on-chain).
                const refreshed = await this.store.getAddress(record.depositAddress);
                if (!refreshed)
                    continue;
                try {
                    await this.triggerSweep(refreshed);
                }
                catch (err) {
                    console.error(`[SweepPoller] Failed to re-dispatch sweep for ${record.depositAddress}:`, err);
                }
            }
        }
        catch (err) {
            console.error("[SweepPoller] Reconcile tick error:", err);
        }
        finally {
            this.isReconciling = false;
        }
    }
    async checkBalance(depositAddress) {
        const balance = await this.publicClient.readContract({
            address: this.config.tokenAddress,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [depositAddress],
        });
        return balance;
    }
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
    async captureFundingDetails(depositAddress) {
        const existing = await this.store.getAddress(depositAddress);
        if (existing?.fundingTxHash)
            return; // already captured on a prior tick
        // Walk backward from the latest block in 10-block chunks. Alchemy's free
        // tier caps eth_getLogs at a 10-block range per request, and a single
        // 10-block window covers the common case (sweepPollInterval is 15s and
        // Sepolia blocks are ~12s, so the funding tx is almost always within
        // 1-2 blocks of `latest`). The wider walk handles the cold-start case
        // where the gateway just resumed after being offline and the funds may
        // have arrived several minutes ago.
        const CHUNK_SIZE = 10n;
        const MAX_CHUNKS = 15; // ~150 blocks ≈ 30 minutes on Sepolia
        try {
            const latestBlock = await this.publicClient.getBlockNumber();
            const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
            let toBlock = latestBlock;
            for (let chunk = 0; chunk < MAX_CHUNKS; chunk++) {
                const fromBlock = toBlock > CHUNK_SIZE ? toBlock - CHUNK_SIZE + 1n : 0n;
                const logs = await this.publicClient.getLogs({
                    address: this.config.tokenAddress,
                    event: transferEvent,
                    args: { to: depositAddress },
                    fromBlock,
                    toBlock,
                });
                if (logs.length > 0) {
                    // Pick the most recent log: highest blockNumber, then highest logIndex.
                    const latest = logs.reduce((a, b) => {
                        if (b.blockNumber !== a.blockNumber) {
                            return b.blockNumber > a.blockNumber ? b : a;
                        }
                        return b.logIndex > a.logIndex ? b : a;
                    });
                    const from = latest.args.from;
                    const value = latest.args.value;
                    if (!from || value === undefined) {
                        console.warn(`[SweepPoller] Funding Transfer for ${depositAddress} missing args; skipping`);
                        return;
                    }
                    await this.store.setFundingDetails(depositAddress, {
                        fundingTxHash: latest.transactionHash,
                        fundingFromAddress: from,
                        fundingAmount: value.toString(),
                    });
                    console.log(`[SweepPoller] Captured funding for ${depositAddress}: tx=${latest.transactionHash} from=${from} value=${value}`);
                    return;
                }
                if (fromBlock === 0n)
                    break;
                // Step the window backward by one chunk for the next iteration.
                toBlock = fromBlock - 1n;
            }
            console.warn(`[SweepPoller] No funding Transfer found for ${depositAddress} in last ~${CHUNK_SIZE * BigInt(MAX_CHUNKS)} blocks`);
        }
        catch (err) {
            console.warn(`[SweepPoller] Failed to capture funding details for ${depositAddress}:`, err);
        }
    }
    async triggerSweep(record) {
        try {
            await this.store.updateStatus(record.depositAddress, "sweeping");
            const response = await fetch(`${this.config.relayerUrl}/sweep`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    depositAddress: record.depositAddress,
                    salt: record.salt,
                    recipientHash: record.recipientHash,
                    refundAddress: record.refundAddress,
                    recipient: record.recipient,
                    ephemeralPubKey: record.ephemeralPublicKey,
                    stealthTag: record.stealthTag,
                    sharedSecret: record.sharedSecret,
                    nonce: record.nonce,
                    // No paylink params — this is a direct ENS deposit
                }),
            });
            if (!response.ok) {
                const err = await response.text();
                throw new Error(`Relayer returned ${response.status}: ${err}`);
            }
            const result = (await response.json());
            await this.store.updateStatus(record.depositAddress, "sweeping", result.jobId);
            console.log(`[SweepPoller] Sweep triggered for ${record.depositAddress}, jobId: ${result.jobId}`);
        }
        catch (err) {
            console.error(`[SweepPoller] Failed to trigger sweep for ${record.depositAddress}:`, err);
            // Revert to pending so we retry on next tick
            await this.store.updateStatus(record.depositAddress, "pending");
        }
    }
}
//# sourceMappingURL=SweepPoller.js.map