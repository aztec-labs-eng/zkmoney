/**
 * WithdrawalTrackingService — Drives a withdrawal record through its phases
 * by submitting it to the bridge-relayer's POST /withdraw and polling
 * GET /withdraw/:jobId.
 *
 * Lifecycle mirror of DepositTrackingService, with two differences:
 *   1. We write pre-POST: `useWithdrawFlow` calls `WithdrawalStore.create` at
 *      phase "submitting" BEFORE the L2 tx is even signed. Once the L2 tx is
 *      mined, the hook calls `WithdrawalStore.markMined` (which rekeys
 *      localId → l2TxHash) and then `tracker.submit(record)` to start the
 *      relayer dance. A crash anywhere between "submitting" and the first
 *      successful POST is recoverable on the next app launch via `resumeAll`.
 *   2. Polling is idempotent on `l2TxHash` — before POSTing we check the
 *      store; if a non-terminal record for this l2TxHash already has a
 *      `jobId`, we resume polling that job rather than spawning a new one.
 *      The relayer has no server-side dedupe today; this is the only guard
 *      against duplicate L1 claim attempts on retry.
 *
 * The relayer's job response carries only `status` (pending|running|done|
 * failed) — no withdraw-specific sub-phase — so our UI phases map:
 *   pending  → awaiting_proven
 *   running  → finalizing_l1
 *   done     → done       (with l1TxHash)
 *   failed   → failed     (with error)
 */

import type { Address, Hash, Hex } from "viem"

import { RELAYER_URL } from "../../config"
import { WithdrawalStore } from "./WithdrawalStore"
import type { WithdrawalPhase, WithdrawalRecord } from "./types"

const DEFAULT_POLL_INTERVAL_MS = 4000

const POST_BACKOFF_INITIAL_MS = 2_000
const POST_BACKOFF_MAX_MS = 60_000
const POST_BACKOFF_MAX_ATTEMPTS = 12 // ~10 minutes of doubling then capping

/**
 * When a record has been in `awaiting_proven` for more than this factor × the
 * current ETA fallback, flip the bubble subline to "Taking longer than usual".
 * Expressed as ms for directness — the ETA table lives in the UI layer; the
 * tracker just cares about elapsed time.
 */
const AWAITING_PROVEN_STALL_MS = 30 * 60 * 1000 // 30 min default stall threshold

interface WithdrawJobStatus {
  jobId: string
  status: "pending" | "running" | "done" | "failed"
  phase?: string
  result?: {
    recipient: Address
    amount: string
    txHash: Hex
  }
  error?: string
}

interface WithdrawSubmitResponse {
  jobId: string
  status: "pending" | string
}

export class WithdrawalTrackingService {
  private static instance: WithdrawalTrackingService | null = null

  private store: WithdrawalStore
  private relayerUrl: string
  private polls = new Map<string, ReturnType<typeof setInterval>>()

  private constructor(store: WithdrawalStore, relayerUrl: string) {
    this.store = store
    this.relayerUrl = relayerUrl
  }

  static get(
    store?: WithdrawalStore,
    relayerUrl: string = RELAYER_URL,
  ): WithdrawalTrackingService {
    if (!WithdrawalTrackingService.instance) {
      if (!store) {
        throw new Error(
          "First call to WithdrawalTrackingService.get() requires a WithdrawalStore",
        )
      }
      WithdrawalTrackingService.instance = new WithdrawalTrackingService(store, relayerUrl)
    }
    return WithdrawalTrackingService.instance
  }

  // ============================================================================
  // Submission
  // ============================================================================

  /**
   * Submit a withdrawal to the relayer. Call this after the hook has
   * transitioned the record through `markMined` (so `l2TxHash` and
   * `blockNumber` are set). Idempotent on `l2TxHash`: if the same
   * l2TxHash is already tracked with a live `jobId`, we resume polling
   * that job instead of spawning a new one.
   */
  async submit(record: WithdrawalRecord): Promise<void> {
    if (!record.l2TxHash || record.blockNumber === undefined || !record.rawAmount) {
      throw new Error(
        `WithdrawalTrackingService.submit: record ${record.localId} missing l2TxHash/blockNumber/rawAmount`,
      )
    }

    const existing = this.store.getByL2TxHash(record.l2TxHash)
    if (existing?.jobId && !isTerminalPhase(existing.phase)) {
      // Already tracked. Ensure we're polling and return.
      this.ensurePolling(existing.l2TxHash!, DEFAULT_POLL_INTERVAL_MS)
      return
    }

    // The relayer expects the raw on-chain amount (what the L2 tx emitted),
    // NOT the user-entered display amount. Using display units here produces
    // a leaf that doesn't match the message in the tx and the witness lookup
    // throws "L2ToL1Message does not exist".
    const jobId = await this.postWithRetry({
      blockNumber: record.blockNumber,
      amount: record.rawAmount,
      recipient: record.recipient,
      l2TxHash: record.l2TxHash,
    })

    if (!jobId) {
      // postWithRetry exhausted attempts — record is already in `failed`.
      return
    }

    await this.store.patch(record.l2TxHash, {
      phase: "awaiting_proven",
      jobId,
    })

    this.ensurePolling(record.l2TxHash, DEFAULT_POLL_INTERVAL_MS)
  }

  /**
   * Manual retry invoked from the UI (the "Retry finalization" button).
   * If the record has a `jobId`, re-enters polling (the permissionless L1
   * consumer will short-circuit if the outbox message has already been
   * consumed). Otherwise re-POSTs.
   */
  async retry(l2TxHash: string): Promise<void> {
    const record = this.store.getByL2TxHash(l2TxHash)
    if (!record) {
      throw new Error(`WithdrawalTrackingService.retry: no record for l2TxHash ${l2TxHash}`)
    }

    if (record.jobId) {
      // Clear the failed state, resume polling.
      await this.store.patch(l2TxHash, { phase: "awaiting_proven", error: undefined })
      this.ensurePolling(l2TxHash, DEFAULT_POLL_INTERVAL_MS)
      return
    }

    if (!record.blockNumber || !record.l2TxHash) {
      throw new Error(
        `WithdrawalTrackingService.retry: record ${l2TxHash} has no jobId and is missing l2TxHash/blockNumber`,
      )
    }

    // No jobId yet — re-POST as a fresh submission.
    await this.submit(record)
  }

  /**
   * Resume tracking for any non-terminal records. Call at app startup after
   * WithdrawalStore has loaded.
   *
   * - Records in `submitting` phase with no `l2TxHash` yet are NOT re-submitted
   *   by this service — they represent a pre-mine state where the hook never
   *   got a chance to call `exitToL1Private`. The hook's own resume logic
   *   (if any) would handle that; otherwise the record stays parked so the
   *   user sees it in the UI and can manually retry or cancel.
   * - Records in `l2_mined` with no `jobId`: the L2 tx mined but the first
   *   POST never landed. Submit now.
   * - Records in `awaiting_proven` / `finalizing_l1` with a `jobId`: resume
   *   polling.
   * - Records in `failed`: skip — user must explicitly retry.
   */
  async resumeAll(pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS): Promise<void> {
    await this.store.load()
    const records = this.store.list()

    let resumed = 0
    let resubmitted = 0

    for (const record of records) {
      if (isTerminalPhase(record.phase)) continue

      // Pre-mine record with no l2TxHash — hook never completed the sign step.
      // Nothing the tracker can do; leave it for the user or hook.
      if (!record.l2TxHash) continue

      if (record.phase === "l2_mined" || (!record.jobId && record.blockNumber !== undefined)) {
        // Need to POST — kick off submit asynchronously.
        void this.submit(record).catch((err) => {
          console.warn(
            `[WithdrawalTracking] resume-submit failed for ${record.l2TxHash}:`,
            err,
          )
        })
        resubmitted++
        continue
      }

      if (record.jobId) {
        this.ensurePolling(record.l2TxHash, pollIntervalMs)
        resumed++
      }
    }

    if (resumed > 0) {
      console.log(`[WithdrawalTracking] resumed polling for ${resumed} withdrawal(s)`)
    }
    if (resubmitted > 0) {
      console.log(`[WithdrawalTracking] re-submitting ${resubmitted} withdrawal(s) on launch`)
    }
  }

  /** Stop polling for a specific withdrawal. The record is left in place. */
  stop(l2TxHash: string): void {
    const key = l2TxHash.toLowerCase()
    const handle = this.polls.get(key)
    if (handle) {
      clearInterval(handle)
      this.polls.delete(key)
    }
  }

  stopAll(): void {
    for (const handle of this.polls.values()) {
      clearInterval(handle)
    }
    this.polls.clear()
  }

  // ============================================================================
  // Internal
  // ============================================================================

  private ensurePolling(l2TxHash: string, intervalMs: number): void {
    const key = l2TxHash.toLowerCase()
    if (this.polls.has(key)) return

    const handle = setInterval(() => {
      void this.tick(l2TxHash)
    }, intervalMs)
    this.polls.set(key, handle)

    void this.tick(l2TxHash)
  }

  private async tick(l2TxHash: string): Promise<void> {
    const record = this.store.getByL2TxHash(l2TxHash)
    if (!record || !record.jobId) {
      this.stop(l2TxHash)
      return
    }
    if (isTerminalPhase(record.phase)) {
      this.stop(l2TxHash)
      return
    }

    let response: WithdrawJobStatus
    try {
      const res = await fetch(`${this.relayerUrl}/withdraw/${record.jobId}`)
      if (res.status === 404) {
        // Transient — job not yet visible to this replica. Keep polling.
        return
      }
      if (!res.ok) {
        this.markStallIfOverdue(record)
        return
      }
      response = (await res.json()) as WithdrawJobStatus
    } catch (err) {
      console.warn(`[WithdrawalTracking] poll failed for ${l2TxHash}:`, err)
      this.markStallIfOverdue(record)
      return
    }

    await this.applyJobStatus(record, response)
  }

  private async applyJobStatus(
    record: WithdrawalRecord,
    response: WithdrawJobStatus,
  ): Promise<void> {
    const l2TxHash = record.l2TxHash!
    const nextPhase = mapRelayerStatusToPhase(response.status)

    if (nextPhase === "done") {
      const l1TxHash = response.result?.txHash
      await this.store.patch(l2TxHash, {
        phase: "done",
        l1TxHash,
        error: undefined,
        stallStartedAt: undefined,
      })
      this.stop(l2TxHash)
      return
    }

    if (nextPhase === "failed") {
      await this.store.patch(l2TxHash, {
        phase: "failed",
        error: response.error ?? "Relayer reported job failure",
      })
      this.stop(l2TxHash)
      return
    }

    // Non-terminal: keep polling. Update phase and clear stall flag if we've
    // just advanced from awaiting_proven → finalizing_l1.
    if (nextPhase !== record.phase) {
      await this.store.patch(l2TxHash, {
        phase: nextPhase,
        stallStartedAt: nextPhase === "finalizing_l1" ? undefined : record.stallStartedAt,
      })
    } else {
      // Same phase as last tick — check for stall.
      this.markStallIfOverdue(record)
    }
  }

  /**
   * If the record has been in `awaiting_proven` longer than the stall
   * threshold and has not yet been marked, stamp `stallStartedAt`. The
   * UI layer reads this to flip the bubble subline to "Taking longer
   * than usual".
   */
  private markStallIfOverdue(record: WithdrawalRecord): void {
    if (record.phase !== "awaiting_proven") return
    if (record.stallStartedAt) return
    const elapsed = Date.now() - record.startTime
    if (elapsed < AWAITING_PROVEN_STALL_MS) return
    void this.store.patch(record.l2TxHash!, {
      phase: "awaiting_proven",
      stallStartedAt: Date.now(),
    })
  }

  /**
   * POST /withdraw with exponential backoff. Returns the relayer-assigned
   * jobId, or null if all attempts failed (in which case the record has
   * been transitioned to `failed`).
   */
  private async postWithRetry(body: {
    blockNumber: number
    amount: string
    recipient: Address
    l2TxHash: Hash
  }): Promise<string | null> {
    let delay = POST_BACKOFF_INITIAL_MS

    for (let attempt = 1; attempt <= POST_BACKOFF_MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch(`${this.relayerUrl}/withdraw`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })

        if (res.ok) {
          const parsed = (await res.json()) as WithdrawSubmitResponse
          return parsed.jobId
        }

        // 400 = schema reject; retrying won't help. Fail fast.
        if (res.status === 400) {
          const err = await res.text().catch(() => `HTTP ${res.status}`)
          await this.failRecord(body.l2TxHash, `Relayer rejected request: ${err}`)
          return null
        }

        // Anything else (5xx, 429, transient network) → back off and retry.
        console.warn(
          `[WithdrawalTracking] POST /withdraw attempt ${attempt} got HTTP ${res.status}`,
        )
      } catch (err) {
        console.warn(
          `[WithdrawalTracking] POST /withdraw attempt ${attempt} network error:`,
          err,
        )
      }

      await sleep(delay)
      delay = Math.min(delay * 2, POST_BACKOFF_MAX_MS)
    }

    await this.failRecord(
      body.l2TxHash,
      `Relayer unreachable after ${POST_BACKOFF_MAX_ATTEMPTS} attempts`,
    )
    return null
  }

  private async failRecord(l2TxHash: string, message: string): Promise<void> {
    try {
      await this.store.patch(l2TxHash, { phase: "failed", error: message })
    } catch (err) {
      console.warn(`[WithdrawalTracking] failRecord patch failed for ${l2TxHash}:`, err)
    }
  }
}

function mapRelayerStatusToPhase(
  status: "pending" | "running" | "done" | "failed",
): WithdrawalPhase {
  switch (status) {
    case "pending":
      return "awaiting_proven"
    case "running":
      return "finalizing_l1"
    case "done":
      return "done"
    case "failed":
      return "failed"
  }
}

function isTerminalPhase(phase: WithdrawalPhase): boolean {
  return phase === "done" || phase === "failed"
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
