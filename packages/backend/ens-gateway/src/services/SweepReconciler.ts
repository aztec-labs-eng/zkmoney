/**
 * SweepReconciler — Periodic reconcile loop for stuck sweep jobs.
 *
 * Lifted from the second half of SweepPoller. The polling half is replaced
 * by TransferListener; this reconciler retains the verbatim stuck-state
 * recovery behaviour:
 *
 *   - Asks the relayer about every record in `sweeping`.
 *   - If the relayer reports `done` → mark `swept`, unless another funding
 *     Transfer arrived while the job was active; in that case dispatch one
 *     follow-up `/resweep`.
 *   - If the relayer reports `failed` or 404 (job lost) → reset to pending
 *     and re-dispatch immediately.
 *   - If the record has been `sweeping` longer than `sweepStaleAfterMs` and
 *     the relayer is unreachable → reset to pending and re-dispatch.
 *
 * Re-dispatch flows through `triggerSweep` (or `triggerResweep` for
 * already-deployed contracts) so the same logic that the listener uses to
 * route initial vs. re-sweep applies on retry.
 */

import {
  createPublicClient,
  http,
  type Address,
  type PublicClient,
} from "viem"

import type { IStealthAddressStore, StealthAddressRecord } from "../stores/IStealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"

export class SweepReconciler {
  private intervalHandle: ReturnType<typeof setInterval> | null = null
  private isReconciling = false
  private publicClient: PublicClient

  constructor(
    private readonly config: GatewayConfig,
    private readonly store: IStealthAddressStore,
  ) {
    this.publicClient = createPublicClient({
      transport: http(config.l1RpcUrl),
    }) as PublicClient
  }

  start(): void {
    if (this.intervalHandle) {
      console.warn("[SweepReconciler] Already running")
      return
    }
    console.log(
      `[SweepReconciler] Starting (interval: ${this.config.sweepReconcileInterval}ms, stale: ${this.config.sweepStaleAfterMs}ms)`,
    )
    this.intervalHandle = setInterval(() => this.tick(), this.config.sweepReconcileInterval)
    this.tick()
  }

  stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle)
      this.intervalHandle = null
    }
    console.log("[SweepReconciler] Stopped")
  }

  private async tick(): Promise<void> {
    if (this.isReconciling) return
    this.isReconciling = true

    try {
      const sweeping = await this.store.getSweepingAddresses()
      if (sweeping.length === 0) return

      for (const record of sweeping) {
        if (!record.sweepJobId) {
          if (record.status === "resweep_pending") {
            try {
              await this.triggerResweep(record)
            } catch (err) {
              console.error(
                `[SweepReconciler] Failed to dispatch pending resweep for ${record.depositAddress}:`,
                err,
              )
            }
          }
          continue
        }

        const ageMs = Date.now() - (record.statusUpdatedAt ?? record.createdAt)
        let lost = false
        let jobStatus: string | undefined

        try {
          const r = await fetch(`${this.config.relayerUrl}/sweep/${record.sweepJobId}`)
          if (r.status === 404) {
            lost = true
          } else if (r.ok) {
            const body = (await r.json().catch(() => null)) as {
              status?: string
              error?: string
            } | null
            jobStatus = body?.status

            if (jobStatus === "done") {
              await this.completeDoneJob(record)
              continue
            }

            if (jobStatus === "failed") {
              console.warn(
                `[SweepReconciler] Job ${record.sweepJobId} for ${
                  record.depositAddress
                } failed on relayer: ${body?.error ?? "(no message)"} — resetting for retry`,
              )
              await this.resetAndRedispatch(record)
              continue
            }

            // in flight — leave alone (no stale-fall-through)
            continue
          }
          // 5xx / unreachable → fall through to stale check
        } catch {
          // Network error — fall through to stale check
        }

        const stale = ageMs > this.config.sweepStaleAfterMs
        if (!lost && !stale) continue

        const reason = lost ? `relayer 404 (job ${record.sweepJobId})` : `stale after ${ageMs}ms`
        console.warn(`[SweepReconciler] Resetting ${record.depositAddress} — ${reason}`)
        await this.resetAndRedispatch(record)
      }
    } catch (err) {
      console.error("[SweepReconciler] Tick error:", err)
    } finally {
      this.isReconciling = false
    }
  }

  private async completeDoneJob(record: StealthAddressRecord): Promise<void> {
    if (record.resweepRequested) {
      console.log(
        `[SweepReconciler] ${record.depositAddress} job ${record.sweepJobId} done; dispatching queued resweep`,
      )
      await this.store.clearResweepRequested(record.depositAddress)
      const refreshed = await this.store.getAddress(record.depositAddress)
      if (!refreshed) return
      await this.triggerResweep(refreshed)
      return
    }

    await this.store.updateStatus(record.depositAddress, "swept")
    console.log(
      `[SweepReconciler] ${record.depositAddress} marked swept (job ${record.sweepJobId} done)`,
    )
  }

  private async resetAndRedispatch(record: StealthAddressRecord): Promise<void> {
    const result = await this.store.resetForRetry(record.depositAddress)
    if (result !== "retried") return

    const refreshed = await this.store.getAddress(record.depositAddress)
    if (!refreshed) return

    try {
      const deployed =
        refreshed.status === "resweep_pending" || (await this.isDeployed(refreshed.depositAddress))
      if (deployed) {
        await this.triggerResweep(refreshed)
      } else {
        await this.triggerSweep(refreshed)
      }
    } catch (err) {
      console.error(
        `[SweepReconciler] Failed to re-dispatch for ${refreshed.depositAddress}:`,
        err,
      )
    }
  }

  private async isDeployed(address: Address): Promise<boolean> {
    const code = await this.publicClient.getCode({ address })
    return !!code && code !== "0x"
  }

  private async triggerSweep(record: StealthAddressRecord): Promise<void> {
    await this.store.updateStatus(record.depositAddress, "sweeping")

    const response = await fetch(`${this.config.relayerUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        depositAddress: record.depositAddress,
        salt: record.salt,
        recipientHash: record.recipientHash,
        recoveryAddress: record.recoveryAddress,
        recipient: record.recipient,
        ephemeralPubKey: record.ephemeralPublicKey,
        blindingSalt: record.blindingSalt,
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      await this.store.updateStatus(record.depositAddress, "pending")
      throw new Error(`/sweep returned ${response.status}: ${err}`)
    }

    const body = (await response.json()) as { jobId: string }
    await this.store.updateStatus(record.depositAddress, "sweeping", body.jobId)
  }

  private async triggerResweep(record: StealthAddressRecord): Promise<void> {
    await this.store.updateStatus(record.depositAddress, "resweep_pending")

    const response = await fetch(`${this.config.relayerUrl}/resweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        depositAddress: record.depositAddress,
        recipient: record.recipient,
        recipientHash: record.recipientHash,
        blindingSalt: record.blindingSalt,
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      await this.store.updateStatus(record.depositAddress, "resweep_pending")
      throw new Error(`/resweep returned ${response.status}: ${err}`)
    }

    const body = (await response.json()) as { jobId: string }
    await this.store.updateStatus(record.depositAddress, "resweep_pending", body.jobId)
  }
}
