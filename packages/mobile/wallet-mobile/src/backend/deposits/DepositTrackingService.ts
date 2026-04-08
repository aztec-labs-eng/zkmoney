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

import { formatUnits, type Address, type Hash } from "viem"

import { ENS_GATEWAY_URL } from "../../config"
import { TOKEN_DECIMALS } from "../../wallet/config"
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
  /** L1 funding tx hash, captured by the gateway's SweepPoller from the on-chain Transfer event. */
  fundingTxHash?: Hash
  /** L1 sender of the funding transfer (gateway-reported). */
  fundingFromAddress?: Address
  /** Funded amount in raw token units (gateway-reported). */
  fundingAmount?: string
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
   * created with phase = "detecting". If a record already exists (e.g. the
   * EIP-681 path wrote it at "awaiting_funds"), the existing phase is
   * preserved — only missing fields get backfilled.
   *
   * Idempotent on the polling side: calling track() twice for the same
   * address is a no-op past the first call.
   */
  async track(depositAddress: Address, opts: TrackOptions): Promise<void> {
    const key = depositAddress.toLowerCase()
    if (this.polls.has(key)) {
      return
    }

    // Don't clobber an existing record's phase. The EIP-681 path writes
    // `awaiting_funds` before calling track(), and we want that phase to
    // stay until the gateway reports `fundingTxHash`.
    const existing = this.store.get(depositAddress)
    if (!existing) {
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
    }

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
   *
   * `awaiting_funds` records ARE polled — they need the gateway-reported
   * fundingTxHash to advance to "detecting". Without polling, an EIP-681
   * deposit that was kicked off in a previous app session would never
   * surface in the UI even after the user signs in their wallet.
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

    // Look up the current local phase to decide whether to promote the
    // record out of `awaiting_funds`. We only advance once the gateway has
    // captured `fundingTxHash` (which proves on-chain confirmation), since
    // the gateway returns `phase: "detecting"` ambiguously for both
    // "waiting for the L1 receipt" and "waiting for the SweepPoller".
    const existing = this.store.get(depositAddress)
    const isAwaitingFunds = existing?.phase === "awaiting_funds"
    const fundsObserved = !!status.fundingTxHash

    let nextPhase: DepositPhase
    if (isAwaitingFunds && !fundsObserved) {
      // No on-chain funds yet — keep the record hidden in awaiting_funds.
      nextPhase = "awaiting_funds"
    } else {
      // Either funds have been observed, or the record was already past
      // awaiting_funds (WC path or earlier promotion). Trust the gateway.
      nextPhase = status.phase as DepositPhase
    }

    const patch: Partial<DepositRecord> & Pick<DepositRecord, "phase"> = {
      phase: nextPhase,
    }
    if (status.jobId) patch.jobId = status.jobId
    if (status.sweepTxHash) patch.sweepTxHash = status.sweepTxHash
    if (status.claimTxHash) patch.claimTxHash = status.claimTxHash
    if (status.error) patch.error = status.error
    // Funding details from the gateway's on-chain Transfer scan. Authoritative
    // for the EIP-681 / manual / third-party paths where we never knew the
    // funding tx locally. For the WC path these will match what we already
    // have, so the overwrite is idempotent.
    if (status.fundingTxHash) {
      patch.fundingTxHash = status.fundingTxHash
      // Mirror to l1TxHash so existing UI code that reads l1TxHash gets the
      // real value (the EIP-681 path wrote a placeholder zero hash).
      patch.l1TxHash = status.fundingTxHash
    }
    if (status.fundingFromAddress) {
      patch.fundingFromAddress = status.fundingFromAddress
      // Authoritative on-chain sender — overwrite the local walletAddress so
      // the UI shows the real funder, not whatever we cached at deeplink time.
      patch.walletAddress = status.fundingFromAddress
    }
    if (status.fundingAmount) {
      patch.fundingAmount = status.fundingAmount
      // Overwrite the user-facing amount with the actual on-chain transfer
      // amount (formatted to whole token units). For the EIP-681 path the
      // user's typed amount is just a hint — Coinbase Wallet lets them
      // change it before signing.
      try {
        patch.amount = formatUnits(BigInt(status.fundingAmount), TOKEN_DECIMALS)
      } catch (err) {
        console.warn(
          `[DepositTracking] formatUnits failed for fundingAmount=${status.fundingAmount}:`,
          err,
        )
      }
    } else if (status.amount) {
      // Fall back to the relayer-reported amount (post-sweep) if the gateway
      // hasn't captured the funding amount yet.
      patch.amount = status.amount
    }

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
