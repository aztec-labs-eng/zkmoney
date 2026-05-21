/**
 * WithdrawalTrackingService — Drives a withdrawal record through its phases
 * by submitting it to the bridge-relayer's POST /withdraw and polling
 * GET /withdraw/:jobId.
 *
 * Lifecycle mirror of DepositTrackingService, with two differences:
 *   1. We write pre-POST: `useWithdrawFlow` calls `WithdrawalStorage.create` at
 *      phase "submitting" BEFORE the L2 tx is even signed. Once the L2 tx is
 *      mined, the hook calls `WithdrawalStorage.markMined` to persist the
 *      `l2TxHash` on the localId-keyed record, then `tracker.submit(record)`
 *      to start the relayer dance. A crash anywhere between "submitting" and
 *      the first successful POST is recoverable on the next app launch via
 *      `resumeAll`.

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

import { isHex } from "viem"
import type { Address, Hash, Hex } from "viem"

import { WithdrawalStorage } from "./WithdrawalStorage"
import type { WithdrawalPhase, WithdrawalRecord } from "./types"

const DEFAULT_POLL_INTERVAL_MS = 4000

const POST_BACKOFF_INITIAL_MS = 2_000
const POST_BACKOFF_MAX_MS = 60_000
const POST_BACKOFF_MAX_ATTEMPTS = 12 // ~10 minutes of doubling then capping

// Fetch timeouts — prevent a slow or hung relayer TCP connection from
// stalling a tick or the whole POST loop. On abort we back off and retry.
const POST_FETCH_TIMEOUT_MS = 15_000
const POLL_FETCH_TIMEOUT_MS = 8_000

// 404-loop cap — a healthy relayer returns the job within a few seconds of
// POST, but a lost job (relayer DB wipe, different replica) will 404 forever.
// After this many consecutive 404s we mark the record failed with a clear
// message instead of polling indefinitely.
const POLL_MAX_CONSECUTIVE_404 = 10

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

export interface WithdrawalTrackingServiceOptions {
  store?: WithdrawalStorage
  relayerUrl: string
  /**
   * Extra headers to send on every relayer request. Used by deployments
   * that gate the relayer at the edge (e.g. dev tier's CloudFront
   * `X-Obsidion-Client` shared-secret check). Empty/undefined is fine
   * for unauthenticated relayers (local sandbox).
   */
  relayerHeaders?: Record<string, string>
}

export class WithdrawalTrackingService {
  private static instance: WithdrawalTrackingService | null = null

  private store: WithdrawalStorage
  private relayerUrl: string
  private relayerHeaders: Record<string, string>
  /** Map from lowercased l2TxHash → timer handle for the NEXT scheduled tick. */
  private polls = new Map<string, ReturnType<typeof setTimeout>>()
  /** Records currently inside an awaited tick; stop() must not clear these. */
  private ticking = new Set<string>()
  /** Records that are stopping — suppress re-scheduling after the await returns. */
  private stopping = new Set<string>()
  /** Consecutive 404 counters keyed by lowercased l2TxHash. */
  private consecutive404 = new Map<string, number>()
  /** Pending stall-patch in-flight, keyed by lowercased l2TxHash. */
  private pendingStallPatches = new Set<string>()

  private constructor(
    store: WithdrawalStorage,
    relayerUrl: string,
    relayerHeaders: Record<string, string>,
  ) {
    this.store = store
    this.relayerUrl = relayerUrl
    this.relayerHeaders = relayerHeaders
  }

  /**
   * Reset the singleton so the next `get()` rebinds with fresh config.
   * Called from the network-switch / account-rotation handler. Stops all
   * outstanding polls first so no tick runs against the old URL.
   *
   * The instance is cleared in a `finally` block so even if a future
   * teardown step in `stopAll()` throws, the singleton slot is still
   * released — the caller's `reset() → get(newOptions)` sequence stays sound.
   */
  static reset(): void {
    const inst = WithdrawalTrackingService.instance
    if (inst) {
      try {
        inst.stopAll()
      } finally {
        WithdrawalTrackingService.instance = null
      }
    }
  }

  /**
   * Singleton accessor. The first call must supply `{ store, relayerUrl }`
   * (the seed); subsequent calls can pass nothing and will receive the same
   * instance. Subsequent calls that DO supply options must pass values that
   * match the existing singleton — a mismatch throws. Use `reset()` first
   * for explicit rebinding (e.g., on network switch).
   */
  static get(options?: WithdrawalTrackingServiceOptions): WithdrawalTrackingService {
    if (!WithdrawalTrackingService.instance) {
      if (!options) {
        throw new Error(
          "First call to WithdrawalTrackingService.get() requires { store, relayerUrl }",
        )
      }
      const invalid: string[] = []
      if (!options.store) invalid.push("store (required)")
      if (typeof options.relayerUrl !== "string" || options.relayerUrl.length === 0) {
        invalid.push(
          `relayerUrl (must be a non-empty string, got ${JSON.stringify(options.relayerUrl)})`,
        )
      }
      if (invalid.length > 0) {
        throw new Error(
          `First call to WithdrawalTrackingService.get() received invalid options: ${invalid.join(
            ", ",
          )}`,
        )
      }
      WithdrawalTrackingService.instance = new WithdrawalTrackingService(
        options.store!,
        options.relayerUrl,
        options.relayerHeaders ?? {},
      )
    } else if (options) {
      const inst = WithdrawalTrackingService.instance
      const mismatched: string[] = []
      if (options.store !== undefined && options.store !== inst.store) {
        mismatched.push("store")
      }
      if (options.relayerUrl !== undefined && options.relayerUrl !== inst.relayerUrl) {
        mismatched.push("relayerUrl")
      }
      if (
        options.relayerHeaders !== undefined &&
        JSON.stringify(options.relayerHeaders) !== JSON.stringify(inst.relayerHeaders)
      ) {
        mismatched.push("relayerHeaders")
      }
      if (mismatched.length > 0) {
        throw new Error(
          `WithdrawalTrackingService.get() called with options that do not match the existing singleton config (mismatched: ${mismatched.join(
            ", ",
          )}). Call reset() first before re-seeding.`,
        )
      }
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

    // Ensure in-memory map reflects disk before the dedupe check. Without
    // this, a concurrent resumeAll can double-POST the same l2TxHash.
    await this.store.load()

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
      // postWithRetry returned null: either it exhausted attempts (record
      // already in `failed`) or the stopping signal fired (record left in
      // its current phase for resumeAll() to pick up later). Either way,
      // there's nothing more to do here.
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
   * Three cases:
   *   1. Record has a `jobId` AND is in phase `failed` → relayer already
   *      marked the job terminal; polling it again is a no-op loop. Clear
   *      jobId + error and fall through to re-POST as a fresh submission.
   *   2. Record has a `jobId` AND is non-terminal (stuck mid-poll) → resume
   *      polling; the permissionless L1 consumer short-circuits if the
   *      outbox message has already been consumed.
   *   3. No `jobId` yet → re-POST as a fresh submission.
   */
  async retry(l2TxHash: string): Promise<void> {
    const record = this.store.getByL2TxHash(l2TxHash)
    if (!record) {
      throw new Error(`WithdrawalTrackingService.retry: no record for l2TxHash ${l2TxHash}`)
    }

    if (record.jobId && record.phase !== "failed") {
      // Case 2: non-terminal job, resume polling.
      await this.store.patch(l2TxHash, { phase: "awaiting_proven", error: undefined })
      this.ensurePolling(l2TxHash, DEFAULT_POLL_INTERVAL_MS)
      return
    }

    // Case 1 or 3: need a fresh job. Clear the terminal jobId (if any) and
    // re-submit. The backend's l2_tx_hash unique constraint (see /withdraw
    // route) will return the existing non-terminal job id on conflict, so
    // the client never double-spends a still-live job.
    if (record.jobId) {
      // Reset to l2_mined (the pre-POST state) — the L2 burn itself is still
      // valid, only the relayer job is terminal.
      await this.store.patch(l2TxHash, {
        phase: "l2_mined",
        jobId: undefined,
        error: undefined,
      })
    }

    if (!record.blockNumber || !record.l2TxHash) {
      throw new Error(
        `WithdrawalTrackingService.retry: record ${l2TxHash} is missing l2TxHash/blockNumber`,
      )
    }

    // Re-read to avoid stale local state after the patch above.
    const fresh = this.store.getByL2TxHash(l2TxHash) ?? record
    await this.submit(fresh)
  }

  /**
   * Resume tracking for any non-terminal records. Call at app startup after
   * WithdrawalStorage has loaded.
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

      // Strict: only resubmit when phase is `l2_mined` AND no jobId. The
      // previous broader `!jobId && blockNumber !== undefined` branch fired
      // on transiently-missing jobId for awaiting_proven/finalizing_l1
      // records, causing duplicate POSTs.
      if (record.phase === "l2_mined" && !record.jobId) {
        void this.submit(record).catch((err) => {
          console.warn(`[WithdrawalTracking] resume-submit failed for ${record.l2TxHash}:`, err)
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
      clearTimeout(handle)
      this.polls.delete(key)
    }
    // If we're racing an in-flight await tick, mark stopping so the loop
    // won't reschedule itself when the await returns.
    if (this.ticking.has(key)) {
      this.stopping.add(key)
    }
    this.consecutive404.delete(key)
  }

  stopAll(): void {
    for (const handle of this.polls.values()) {
      clearTimeout(handle)
    }
    this.polls.clear()
    for (const key of this.ticking) {
      this.stopping.add(key)
    }
    this.consecutive404.clear()
  }

  // ============================================================================
  // Internal
  // ============================================================================

  /**
   * Start a self-scheduling tick loop for the given withdrawal. Each tick
   * awaits the previous tick's completion before scheduling the next, so
   * slow relayer responses can't pile up overlapping ticks that last-write-
   * win on AsyncStorage.
   */
  private ensurePolling(l2TxHash: string, intervalMs: number): void {
    const key = l2TxHash.toLowerCase()
    if (this.polls.has(key) || this.ticking.has(key)) return
    // Clear any residual stopping flag from a previous run.
    this.stopping.delete(key)

    const loop = async () => {
      if (this.stopping.has(key)) {
        this.stopping.delete(key)
        return
      }
      this.polls.delete(key)
      this.ticking.add(key)
      try {
        await this.tick(l2TxHash)
      } finally {
        this.ticking.delete(key)
      }
      if (this.stopping.has(key)) {
        this.stopping.delete(key)
        return
      }
      // Only reschedule if the tick didn't transition the record to terminal
      // (tick calls stop() on terminal phases, which sets stopping=true).
      const current = this.store.getByL2TxHash(l2TxHash)
      if (!current || isTerminalPhase(current.phase)) return
      this.polls.set(key, setTimeout(loop, intervalMs))
    }

    // Kick off immediately; subsequent ticks are scheduled by the loop.
    void loop()
  }

  private async tick(l2TxHash: string): Promise<void> {
    const key = l2TxHash.toLowerCase()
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
      const res = await fetchWithTimeout(
        `${this.relayerUrl}/withdraw/${record.jobId}`,
        POLL_FETCH_TIMEOUT_MS,
        { headers: this.relayerHeaders },
      )
      if (res.status === 404) {
        const count = (this.consecutive404.get(key) ?? 0) + 1
        this.consecutive404.set(key, count)
        if (count >= POLL_MAX_CONSECUTIVE_404) {
          await this.failRecord(
            l2TxHash,
            `Relayer could not find job ${record.jobId} after ${count} checks.`,
          )
          this.stop(l2TxHash)
        }
        return
      }
      if (!res.ok) {
        this.markStallIfOverdue(record)
        return
      }
      response = (await res.json()) as WithdrawJobStatus
      this.consecutive404.delete(key)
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
      // Validate the relayer's response shape before trusting it. A done
      // payload must carry a well-formed txHash and match the record's
      // recipient + rawAmount — drift would surface as a broken Etherscan
      // link or mask an incident.
      const result = response.result
      const mismatch = describeDoneMismatch(record, result)
      if (mismatch) {
        console.warn(
          `[WithdrawalTracking] relayer returned inconsistent done for ${l2TxHash}: ${mismatch}`,
        )
        await this.store.patch(l2TxHash, {
          phase: "failed",
          error: `Relayer returned inconsistent result: ${mismatch}`,
        })
        this.stop(l2TxHash)
        return
      }
      await this.store.patch(l2TxHash, {
        phase: "done",
        l1TxHash: result!.txHash,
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
    const key = record.l2TxHash!.toLowerCase()
    // Guard the fire-and-forget patch so a slow persist doesn't race with
    // itself if tick fires again before the first patch lands.
    if (this.pendingStallPatches.has(key)) return
    this.pendingStallPatches.add(key)
    void this.store
      .patch(record.l2TxHash!, {
        phase: "awaiting_proven",
        stallStartedAt: Date.now(),
      })
      .finally(() => {
        this.pendingStallPatches.delete(key)
      })
  }

  /**
   * POST /withdraw with exponential backoff. Returns the relayer-assigned
   * jobId, or null if all attempts failed (in which case the record has
   * been transitioned to `failed`) **or** the stopping signal fired
   * (record left in its current phase).
   */
  private async postWithRetry(body: {
    blockNumber: number
    amount: string
    recipient: Address
    l2TxHash: Hash
  }): Promise<string | null> {
    const key = body.l2TxHash.toLowerCase()
    let delay = POST_BACKOFF_INITIAL_MS

    for (let attempt = 1; attempt <= POST_BACKOFF_MAX_ATTEMPTS; attempt++) {
      // Honour stop()/stopAll()/reset() that may have fired since the last
      // iteration. We bail without failRecord — leaving the record in its
      // current phase so resumeAll() (or a future retry) can pick it up.
      if (this.stopping.has(key)) return null

      try {
        const res = await fetchWithTimeout(
          `${this.relayerUrl}/withdraw`,
          POST_FETCH_TIMEOUT_MS,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", ...this.relayerHeaders },
            body: JSON.stringify(body),
          },
        )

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
        console.warn(`[WithdrawalTracking] POST /withdraw attempt ${attempt} network error:`, err)
      }

      await this.cancellableSleep(delay, key)
      if (this.stopping.has(key)) return null
      delay = Math.min(delay * 2, POST_BACKOFF_MAX_MS)
    }

    await this.failRecord(
      body.l2TxHash,
      `Relayer unreachable after ${POST_BACKOFF_MAX_ATTEMPTS} attempts`,
    )
    return null
  }

  /**
   * Sleep for `ms` while polling the `stopping` set. Returns early if the
   * stopping flag is set for `key`, without rejecting. Worst-case wake
   * latency is `STOPPING_POLL_MS`.
   */
  private async cancellableSleep(ms: number, key: string): Promise<void> {
    const STOPPING_POLL_MS = 250
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (this.stopping.has(key)) return
      const remaining = deadline - Date.now()
      await sleep(Math.min(STOPPING_POLL_MS, remaining))
    }
  }

  private async failRecord(l2TxHash: string, message: string): Promise<void> {
    try {
      await this.store.patch(l2TxHash, { phase: "failed", error: message })
    } catch (err) {
      console.warn(`[WithdrawalTracking] failRecord patch failed for ${l2TxHash}:`, err)
    }
  }
}

/**
 * Validate the relayer's `done` payload against the record we submitted.
 * Returns a human-readable mismatch description, or null if the payload
 * matches. Protects against relayer misbehavior or bookkeeping drift.
 */
function describeDoneMismatch(
  record: WithdrawalRecord,
  result: WithdrawJobStatus["result"] | undefined,
): string | null {
  if (!result) return "missing result"
  if (!result.txHash || !isHex(result.txHash)) return "invalid l1 txHash"
  if (!result.recipient) return "missing recipient"
  if (result.recipient.toLowerCase() !== record.recipient.toLowerCase()) {
    return `recipient mismatch (expected ${record.recipient})`
  }
  if (result.amount === undefined || result.amount === null) return "missing amount"
  if (record.rawAmount && String(result.amount) !== record.rawAmount) {
    return `amount mismatch (expected ${record.rawAmount})`
  }
  return null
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

/**
 * `fetch` with an AbortController timeout. On abort the promise rejects so
 * the caller's catch block runs its transient-failure handling (backoff for
 * POST, skip-tick for GET). React Native ≥0.72 supports AbortController.
 */
function fetchWithTimeout(
  input: string,
  timeoutMs: number,
  init: RequestInit = {},
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer)
  })
}
