/**
 * DepositTrackingService — Polls the ENS gateway's /deposit-status endpoint
 * to follow a stealth deposit through the bridge flow.
 *
 * Lifecycle:
 *   1. WalletConnectContext sees the L1 tx confirm.
 *   2. Calls track(depositAddress, { l1TxHash, amount, ... }) on this service.
 *   3. Service writes a "detecting" record to DepositStore and starts polling.
 *   4. Each poll fetches /deposit-status/:depositAddress, maps the response
 *      onto a DepositPhase, and patches DepositStore via upsert().
 *   5. On a terminal phase (done/failed) the poll loop stops automatically.
 *
 * Persistence:
 *   Active polls are recovered from DepositStore on startup — any record
 *   whose phase isn't terminal gets re-tracked. This means a hot-reload or
 *   app kill won't lose deposit visibility.
 */

import type { Address, Hash } from "viem"

import { ENS_GATEWAY_URL } from "../../config"
import { DepositStore, type DepositPhase, type DepositRecord } from "./DepositStore"

const DEFAULT_POLL_INTERVAL_MS = 4000

interface GatewayDepositStatus {
  depositAddress: Address
  phase: "detecting" | "sweeping" | "claiming" | "stalled" | "done" | "failed"
  jobId?: string
  sweepTxHash?: Hash
  claimTxHash?: string
  amount?: string
  error?: string
}

export interface TrackOptions {
  l1TxHash: Hash
  l1ChainId: number
  amount: string
  tokenSymbol: string
  /** Optional override for the poll interval (default: 4000 ms) */
  pollIntervalMs?: number
}

export class DepositTrackingService {
  private static instance: DepositTrackingService | null = null
  private store: DepositStore
  private gatewayUrl: string
  private polls = new Map<string, ReturnType<typeof setInterval>>()

  private constructor(store: DepositStore, gatewayUrl: string) {
    this.store = store
    this.gatewayUrl = gatewayUrl
  }

  static get(store?: DepositStore, gatewayUrl: string = ENS_GATEWAY_URL): DepositTrackingService {
    if (!DepositTrackingService.instance) {
      if (!store) {
        throw new Error("First call to DepositTrackingService.get() requires a DepositStore")
      }
      DepositTrackingService.instance = new DepositTrackingService(store, gatewayUrl)
    }
    return DepositTrackingService.instance
  }

  // ============================================================================
  // Tracking
  // ============================================================================

  /**
   * Begin tracking a deposit. If we don't already have a record, one is
   * created with phase = "detecting". Idempotent: calling track() twice for
   * the same address is a no-op past the first call.
   */
  async track(depositAddress: Address, opts: TrackOptions): Promise<void> {
    const key = depositAddress.toLowerCase()
    if (this.polls.has(key)) {
      return
    }

    await this.store.upsert(
      depositAddress,
      { phase: "detecting" },
      {
        l1TxHash: opts.l1TxHash,
        l1ChainId: opts.l1ChainId,
        amount: opts.amount,
        tokenSymbol: opts.tokenSymbol,
        startTime: Date.now(),
      },
    )

    const interval = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    const handle = setInterval(() => {
      void this.tick(depositAddress)
    }, interval)
    this.polls.set(key, handle)

    // Run an immediate first tick rather than waiting `interval` ms.
    void this.tick(depositAddress)
  }

  /**
   * Resume tracking for any non-terminal records previously persisted to the
   * store. Call this once at app startup.
   *
   * `l1_pending` records are intentionally skipped — those need an L1 receipt
   * watcher (handled by WalletConnectContext) to bump the phase to "detecting"
   * before the gateway has anything useful to report. Polling them here would
   * just generate 404s forever.
   */
  async resumeAll(pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS): Promise<void> {
    await this.store.load()
    const records = this.store.list()
    let resumed = 0
    for (const record of records) {
      if (isTerminalPhase(record.phase)) continue
      if (record.phase === "l1_pending") continue
      const key = record.depositAddress.toLowerCase()
      if (this.polls.has(key)) continue

      const handle = setInterval(() => {
        void this.tick(record.depositAddress)
      }, pollIntervalMs)
      this.polls.set(key, handle)
      void this.tick(record.depositAddress)
      resumed++
    }
    if (resumed > 0) {
      console.log(`[DepositTracking] resumed polling for ${resumed} record(s)`)
    }
  }

  /** Stop polling for a specific deposit. The store record is left in place. */
  stop(depositAddress: Address): void {
    const key = depositAddress.toLowerCase()
    const handle = this.polls.get(key)
    if (handle) {
      clearInterval(handle)
      this.polls.delete(key)
    }
  }

  /** Stop all active polls. Used for tests / teardown. */
  stopAll(): void {
    for (const handle of this.polls.values()) {
      clearInterval(handle)
    }
    this.polls.clear()
  }

  // ============================================================================
  // Internal
  // ============================================================================

  private async tick(depositAddress: Address): Promise<void> {
    let status: GatewayDepositStatus
    try {
      const url = `${this.gatewayUrl}/deposit-status/${depositAddress}`
      const res = await fetch(url)
      if (!res.ok) {
        // 404 means the gateway hasn't seen this address yet — keep waiting.
        // SweepPoller stores addresses synchronously when generated, so 404
        // should be transient at worst.
        if (res.status === 404) return
        // The gateway proxies the relayer's job and translates errors into
        // in-band phase: "stalled" responses, so a 5xx here means the
        // gateway itself is unreachable. Mark the record stalled so the UI
        // reflects the issue, but keep polling — recovery is handled by
        // the gateway's reconcile loop once it comes back.
        console.warn(`[DepositTracking] ${depositAddress} → gateway HTTP ${res.status}`)
        await this.markStalled(depositAddress, `Gateway HTTP ${res.status}`)
        return
      }
      status = (await res.json()) as GatewayDepositStatus
    } catch (err) {
      // Network error reaching the gateway entirely. Same handling as above.
      console.warn(`[DepositTracking] poll failed for ${depositAddress}:`, err)
      await this.markStalled(
        depositAddress,
        err instanceof Error ? err.message : String(err),
      )
      return
    }

    const patch: Partial<DepositRecord> & Pick<DepositRecord, "phase"> = {
      phase: status.phase as DepositPhase,
    }
    if (status.jobId) patch.jobId = status.jobId
    if (status.sweepTxHash) patch.sweepTxHash = status.sweepTxHash
    if (status.claimTxHash) patch.claimTxHash = status.claimTxHash
    if (status.error) patch.error = status.error

    try {
      const updated = await this.store.upsert(depositAddress, patch)
      console.log(
        `[DepositTracking] ${depositAddress} → ${updated.phase}`,
        updated.jobId ? `(jobId=${updated.jobId})` : "",
      )
    } catch (err) {
      console.warn(`[DepositTracking] upsert failed for ${depositAddress}:`, err)
      return
    }

    if (isTerminalPhase(status.phase)) {
      console.log(`[DepositTracking] reached terminal phase ${status.phase}, stopping poll for ${depositAddress}`)
      this.stop(depositAddress)
    }
  }

  /**
   * Patch a record to phase: "stalled" with an explanatory error. Used when
   * we can't reach the gateway at all (the gateway already returns
   * phase: "stalled" inline when *it* can't reach the relayer). Polling
   * continues — stalled is non-terminal.
   */
  private async markStalled(depositAddress: Address, error: string): Promise<void> {
    try {
      await this.store.upsert(depositAddress, { phase: "stalled", error })
    } catch (err) {
      console.warn(`[DepositTracking] markStalled upsert failed for ${depositAddress}:`, err)
    }
  }
}

function isTerminalPhase(phase: DepositPhase): boolean {
  return phase === "done" || phase === "failed"
}
