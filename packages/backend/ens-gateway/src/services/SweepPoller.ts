// FROZEN — Obsidion deposit (L1→L2 stealth-bridge) role. Part of the
// Obsidion-side deposit infrastructure, frozen for the live-deployment
// integration: the deposit path is subsumed by oxide-native relayer/SIPA infra
// and rewires in a follow-up, so it is intentionally NOT extended or
// dev-configured here — no behavior change (DESIGN.md §2.4). ens-gateway's L2
// tag / XMTP / App-Attest roles are unaffected and remain live.

/**
 * SweepPoller — Reconcile loop for in-flight stealth sweeps.
 *
 * Funding *detection* now lives in `TransferListener` (Transfer-event driven).
 * This class is reduced to its reconcile responsibility: it polls the
 * relayer for the status of sweeps already dispatched and unsticks deposits
 * the relayer dropped or failed.
 *
 * Follows the RefundScheduler pattern (setInterval + isRunning concurrency
 * guard). The name is retained (the loop still *polls* the relayer's
 * `/sweep/:jobId` status endpoint) so the standalone worker entry
 * (`poller.ts`), the `SWEEP_POLLER_ENABLED` flag, and the deployment wiring
 * keep working unchanged.
 */

import type { IStealthAddressStore, StealthAddressRecord } from "../stores/IStealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"

export class SweepPoller {
  private reconcileHandle: ReturnType<typeof setInterval> | null = null
  private isReconciling = false
  private config: GatewayConfig
  private store: IStealthAddressStore

  constructor(config: GatewayConfig, store: IStealthAddressStore) {
    this.config = config
    this.store = store
  }

  start(): void {
    if (this.reconcileHandle) {
      console.warn("[SweepPoller] Already running")
      return
    }

    console.log(
      `[SweepPoller] Starting reconcile loop (reconcile: ${this.config.sweepReconcileInterval}ms, stale: ${this.config.sweepStaleAfterMs}ms)`,
    )
    this.reconcileHandle = setInterval(
      () => this.tickReconcile(),
      this.config.sweepReconcileInterval,
    )
    // Run immediately on start
    this.tickReconcile()
  }

  stop(): void {
    if (this.reconcileHandle) {
      clearInterval(this.reconcileHandle)
      this.reconcileHandle = null
    }
    console.log("[SweepPoller] Stopped")
  }

  /**
   * Reconcile loop — scans every record currently in the sweeping state and
   * decides whether the relayer is still working on it. This
   * loop handles what relayer won't: jobs the relayer marked failed,
   * rows whose dispatch died before the ack (no jobId), a stalled or
   * unreachable relayer, and the residual 404 case (relayer DB wiped or
   * reset — e.g. tier recreation).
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
   * waiting for a re-detection — by the time we're recovering, the funds
   * have usually already been moved off the deposit address (the prior
   * crashed sweep may have actually completed on-chain), so a fresh Transfer
   * would never re-fire. The relayer's BridgeService now detects the
   * "already deployed" case and recovers via portal logs.
   *
   * After MAX_RETRIES resets the record transitions to terminal "failed"
   * instead of looping forever.
   */
  private async tickReconcile(): Promise<void> {
    if (this.isReconciling) return
    this.isReconciling = true

    try {
      const sweeping = await this.store.getSweepingAddresses()
      if (sweeping.length === 0) return

      for (const record of sweeping) {
        const ageMs = Date.now() - (record.statusUpdatedAt ?? record.createdAt)
        let lost = false
        let jobStatus: string | undefined

        // No jobId: the dispatch died before the relayer's ack, so nothing
        // is in flight and no fresh Transfer will re-fire (the detector
        // skips non-pending rows). Fall through to the stale check to
        // re-dispatch; the age gate avoids racing a mid-POST dispatch.
        if (record.sweepJobId) {
          try {
            const r = await fetch(`${this.config.relayerUrl}/sweep/${record.sweepJobId}`, {
              headers: this.config.relayerHeaders ?? {},
            })
            if (r.status === 404) {
              // The relayer's store (Postgres, restart-surviving) has no row
              // for this jobId — a wiped/reset relayer DB or a never-persisted
              // job. Definitive signal that we need to re-dispatch.
              lost = true
            } else if (r.ok) {
              const body = (await r.json().catch(() => null)) as {
                status?: string
                error?: string
              } | null
              jobStatus = body?.status

              if (jobStatus === "done") {
                // Relayer has the job and it completed cleanly. The gateway
                // record is the source of truth for `swept`, and nothing else
                // updates it — without this branch, the reconcile loop falls
                // through to the stale check and incorrectly retries a
                // successfully-completed deposit (the bug we just hit:
                // 0x720E4B21... was reset 10min after a successful sweep+claim).
                await this.store.updateStatus(record.depositAddress, "swept")
                console.log(
                  `[SweepPoller] ${record.depositAddress} marked swept (job ${record.sweepJobId} done)`,
                )
                continue
              }

              if (jobStatus === "failed") {
                // Relayer surfaced a real failure. Drop into the retry path
                // immediately rather than waiting for the stale timer.
                console.warn(
                  `[SweepPoller] Job ${record.sweepJobId} for ${
                    record.depositAddress
                  } failed on relayer: ${body?.error ?? "(no message)"} — resetting for retry`,
                )
                const result = await this.store.resetForRetry(record.depositAddress)
                if (result === "retried") {
                  const refreshed = await this.store.getAddress(record.depositAddress)
                  if (refreshed) {
                    try {
                      await this.triggerSweep(refreshed)
                    } catch (err) {
                      console.error(
                        `[SweepPoller] Failed to re-dispatch sweep for ${record.depositAddress}:`,
                        err,
                      )
                    }
                  }
                }
                continue
              }

              // status === "pending" / "running" / unknown → still in flight,
              // leave alone (no stale-fall-through). The age cap exists only
              // to handle relayer outages, not still-progressing jobs.
              continue
            }
            // Other non-2xx (5xx / unreachable) → fall through to stale check
          } catch {
            // Network error — fall through to stale check
          }
        }

        const stale = ageMs > this.config.sweepStaleAfterMs

        if (!lost && !stale) continue

        const reason = lost
          ? `relayer 404 (job ${record.sweepJobId})`
          : `${record.sweepJobId ? "stale" : "dispatch never acked; stale"} after ${ageMs}ms`
        console.warn(`[SweepPoller] Resetting ${record.depositAddress} — ${reason}`)

        const result = await this.store.resetForRetry(record.depositAddress)
        if (result !== "retried") continue

        // The reset cleared sweepJobId and bumped status back to pending.
        // Re-load the record and dispatch a new sweep immediately so we
        // don't depend on a fresh Transfer (which won't arrive if the prior
        // attempt actually completed on-chain).
        const refreshed = await this.store.getAddress(record.depositAddress)
        if (!refreshed) continue
        try {
          await this.triggerSweep(refreshed)
        } catch (err) {
          console.error(
            `[SweepPoller] Failed to re-dispatch sweep for ${record.depositAddress}:`,
            err,
          )
        }
      }
    } catch (err) {
      console.error("[SweepPoller] Reconcile tick error:", err)
    } finally {
      this.isReconciling = false
    }
  }

  private async triggerSweep(record: StealthAddressRecord): Promise<void> {
    try {
      await this.store.updateStatus(record.depositAddress, "sweeping")

      // The /sweep payload carries neither `stealthTag` nor `nonce` — the L2
      // bridge `claim` recomputes the stealth tag internally from
      // `(shared_secret, recipient)`.
      const response = await fetch(`${this.config.relayerUrl}/sweep`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(this.config.relayerHeaders ?? {}) },
        body: JSON.stringify({
          depositAddress: record.depositAddress,
          salt: record.salt,
          recipientHash: record.recipientHash,
          refundAddress: record.refundAddress,
          recipient: record.recipient,
          ephemeralPubKey: record.ephemeralPublicKey,
          sharedSecret: record.sharedSecret,
          // No paylink params — this is a direct ENS deposit
        }),
      })

      if (!response.ok) {
        const err = await response.text()
        throw new Error(`Relayer returned ${response.status}: ${err}`)
      }

      const result = (await response.json()) as { jobId: string }
      await this.store.updateStatus(record.depositAddress, "sweeping", result.jobId)
      console.log(
        `[SweepPoller] Sweep re-dispatched for ${record.depositAddress}, jobId: ${result.jobId}`,
      )
    } catch (err) {
      console.error(`[SweepPoller] Failed to trigger sweep for ${record.depositAddress}:`, err)
      // Revert to pending so we retry on next reconcile tick
      await this.store.updateStatus(record.depositAddress, "pending")
    }
  }
}
