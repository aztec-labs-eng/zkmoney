/**
 * DepositTrackingService — Polls the ENS gateway's /deposit-status endpoint
 * to follow a stealth deposit through the bridge flow.
 *
 * Lifecycle:
 *   1. WalletConnectContext sees the L1 tx confirm.
 *   2. Calls track(depositAddress, { l1TxHash, amount, ... }) on this service.
 *   3. Service writes a "detecting" record to DepositStorage and starts polling.
 *   4. Each poll fetches /deposit-status/:depositAddress, maps the response
 *      onto a DepositPhase, and patches DepositStorage via upsert().
 *   5. On a terminal phase (done/failed) the poll loop stops automatically.
 *
 * Persistence:
 *   Active polls are recovered from DepositStorage on startup — any record
 *   whose phase isn't terminal gets re-tracked. This means a hot-reload or
 *   app kill won't lose deposit visibility.
 */

import { formatUnits, type Address, type Hash } from "viem"

import { DepositStorage, type DepositPhase, type DepositRecord } from "./DepositStorage"

const DEFAULT_POLL_INTERVAL_MS = 4000

/**
 * Hard TTL for a deposit intent. If no funds have been observed on-chain
 * within this window the record is marked `expired` and polling stops. The
 * gate is "funds observed", not "phase", so a slow sweep that already saw
 * funds will never expire — only user-abandoned intents do.
 *
 * Revival (funds that land late) is handled by reviveExpired() on app start.
 */
const DEPOSIT_TTL_MS = 30 * 60 * 1000

const POLL_FETCH_TIMEOUT_MS = 8_000
const POLL_BACKOFF_INITIAL_MS = 8_000
const POLL_BACKOFF_MAX_MS = 60_000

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

export interface DepositTrackingServiceOptions {
  /**
   * Required on the first call. Subsequent calls may omit options; if options
   * ARE supplied on a later call they must match the seeded config (see `get`).
   */
  store?: DepositStorage
  /** ENS gateway base URL (e.g. "https://gateway.example.com"). */
  gatewayUrl: string
  /** Token decimal count, used to format raw on-chain funding amounts for the UI. */
  tokenDecimals: number
  /**
   * Optional app-level hook for when the gateway proves which L1 wallet funded
   * a deposit. Mobile uses this to save deposit-attested contacts; front-core
   * stays platform-neutral.
   */
  onFundingWalletDetected?: (params: DepositFundingWalletContact) => Promise<void>
}

export interface DepositFundingWalletContact {
  address: Address
  walletName?: string
  walletImageUrl?: string
  walletProvider?: string
  lastUsedAt?: number
}

export class DepositTrackingService {
  private static instance: DepositTrackingService | null = null
  private store: DepositStorage
  private gatewayUrl: string
  private tokenDecimals: number
  private onFundingWalletDetected?: (params: DepositFundingWalletContact) => Promise<void>
  private polls = new Map<string, ReturnType<typeof setInterval>>()
  private ticking = new Set<string>()
  private pollFailures = new Map<string, { count: number; nextAttemptMs: number }>()

  private constructor(
    store: DepositStorage,
    gatewayUrl: string,
    tokenDecimals: number,
    onFundingWalletDetected?: (params: DepositFundingWalletContact) => Promise<void>,
  ) {
    this.store = store
    this.gatewayUrl = gatewayUrl
    this.tokenDecimals = tokenDecimals
    this.onFundingWalletDetected = onFundingWalletDetected
  }

  /**
   * Singleton accessor. The first call must supply `{ store, gatewayUrl, tokenDecimals }`
   * (the seed); subsequent calls can pass nothing and will receive the same
   * instance. Subsequent calls that DO supply options must pass values that
   * match the existing singleton — a mismatch throws so a stale `gatewayUrl`
   * or `tokenDecimals` from a network/account switch can't silently route
   * calls against the old config. Call `reset()` first for explicit rebinding.
   */
  static get(options?: DepositTrackingServiceOptions): DepositTrackingService {
    if (!DepositTrackingService.instance) {
      if (!options) {
        throw new Error(
          "First call to DepositTrackingService.get() requires { store, gatewayUrl, tokenDecimals }",
        )
      }
      const invalid: string[] = []
      if (!options.store) invalid.push("store (required)")
      if (typeof options.gatewayUrl !== "string" || options.gatewayUrl.length === 0) {
        invalid.push(
          `gatewayUrl (must be a non-empty string, got ${JSON.stringify(options.gatewayUrl)})`,
        )
      }
      if (
        typeof options.tokenDecimals !== "number" ||
        !Number.isInteger(options.tokenDecimals) ||
        options.tokenDecimals < 0
      ) {
        invalid.push(
          `tokenDecimals (must be a non-negative integer, got ${JSON.stringify(
            options.tokenDecimals,
          )})`,
        )
      }
      if (invalid.length > 0) {
        throw new Error(
          `First call to DepositTrackingService.get() received invalid options: ${invalid.join(
            ", ",
          )}`,
        )
      }
      DepositTrackingService.instance = new DepositTrackingService(
        options.store!,
        options.gatewayUrl,
        options.tokenDecimals,
        options.onFundingWalletDetected,
      )
    } else if (options) {
      // Singleton already seeded — refuse to silently ignore a different
      // gatewayUrl/tokenDecimals. A mismatched store is also caught so a
      // network-switch flow that forgets to call reset() blows up loudly.
      const inst = DepositTrackingService.instance
      const mismatched: string[] = []
      if (options.store !== undefined && options.store !== inst.store) {
        mismatched.push("store")
      }
      if (options.gatewayUrl !== undefined && options.gatewayUrl !== inst.gatewayUrl) {
        mismatched.push("gatewayUrl")
      }
      if (options.tokenDecimals !== undefined && options.tokenDecimals !== inst.tokenDecimals) {
        mismatched.push("tokenDecimals")
      }
      if (mismatched.length > 0) {
        throw new Error(
          `DepositTrackingService.get() called with options that do not match the existing singleton config (mismatched: ${mismatched.join(
            ", ",
          )}). Call reset() first before re-seeding.`,
        )
      }
      if (options.onFundingWalletDetected) {
        inst.onFundingWalletDetected = options.onFundingWalletDetected
      }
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
          walletAddress: "unknown",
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
   *
   * `expired` records are skipped here — reviveExpired() handles them with
   * a one-shot check instead of starting a recurring poll. Any record that
   * is already past the TTL is marked `expired` immediately rather than
   * queuing a poll that would expire on its first tick anyway.
   */
  async resumeAll(pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS): Promise<void> {
    await this.store.load()
    const records = this.store.list()
    let resumed = 0
    let expiredOnResume = 0
    for (const record of records) {
      if (isTerminalPhase(record.phase)) continue
      if (record.phase === "expired") continue
      if (record.phase === "l1_pending") continue

      // Prune records that would expire on their first tick anyway — e.g.
      // app was killed mid-flow and reopened an hour later.
      if (this.isExpired(record)) {
        console.log(`[DepositTracking] ${record.depositAddress} expired while app was closed`)
        try {
          await this.store.upsert(record.depositAddress, { phase: "expired" })
          expiredOnResume++
        } catch (err) {
          console.warn(
            `[DepositTracking] failed to mark expired on resume: ${record.depositAddress}`,
            err,
          )
        }
        continue
      }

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
    if (expiredOnResume > 0) {
      console.log(`[DepositTracking] pruned ${expiredOnResume} expired record(s) on resume`)
    }
  }

  /**
   * One-shot revival check for expired records. For each record in the
   * `expired` phase, hit /deposit-status once. If the gateway reports a
   * fundingTxHash, the deposit actually landed after we stopped polling —
   * restore to the gateway-reported phase and resume the normal poll loop.
   * If the gateway still shows empty, the record stays expired.
   *
   * Call this once at app startup, AFTER resumeAll(), so records that just
   * transitioned into `expired` during resume are included in the check.
   *
   * Rationale: TTL is "the user never showed up in 30 min". But the backend
   * SweepPoller runs independently and can still process funds that land at
   * minute 45. This check gives the UI a chance to catch up on cold start
   * without burning polls on all the dead intents.
   */
  async reviveExpired(): Promise<void> {
    await this.store.load()
    const expired = this.store.list().filter((r) => r.phase === "expired")
    if (expired.length === 0) return

    console.log(`[DepositTracking] running revival check for ${expired.length} expired record(s)`)
    let revived = 0

    for (const record of expired) {
      try {
        const url = `${this.gatewayUrl}/deposit-status/${record.depositAddress}`
        const res = await fetchWithTimeout(url, POLL_FETCH_TIMEOUT_MS)
        if (!res.ok) continue

        const status = (await res.json()) as GatewayDepositStatus
        if (!status.fundingTxHash) continue // still no funds → stays expired

        console.log(
          `[DepositTracking] reviving ${record.depositAddress}: funds detected (${status.fundingTxHash})`,
        )
        // Restore the record with BOTH the gateway-reported phase AND the
        // funding details. Writing fundingTxHash is critical: it's the gate
        // isExpired() uses to decide "this record has seen funds, never
        // expire it again". Without it, track()'s very first tick would
        // immediately re-expire the record (its startTime is >TTL old) and
        // the UI would never see it.
        //
        // l1TxHash is also mirrored because the EIP-681 / manual paths wrote
        // a placeholder zero hash — the real hash is whatever the gateway
        // observed on-chain.
        const revivalPatch: Partial<DepositRecord> & Pick<DepositRecord, "phase"> = {
          phase: status.phase as DepositPhase,
          fundingTxHash: status.fundingTxHash,
          l1TxHash: status.fundingTxHash,
        }
        if (status.fundingFromAddress) {
          revivalPatch.fundingFromAddress = status.fundingFromAddress
          revivalPatch.walletAddress = status.fundingFromAddress
        }
        if (status.fundingAmount) {
          revivalPatch.fundingAmount = status.fundingAmount
          try {
            revivalPatch.amount = formatUnits(BigInt(status.fundingAmount), this.tokenDecimals)
          } catch (err) {
            console.warn(
              `[DepositTracking] revival formatUnits failed for fundingAmount=${status.fundingAmount}:`,
              err,
            )
          }
        }
        if (status.jobId) revivalPatch.jobId = status.jobId
        if (status.sweepTxHash) revivalPatch.sweepTxHash = status.sweepTxHash
        if (status.claimTxHash) revivalPatch.claimTxHash = status.claimTxHash
        await this.store.upsert(record.depositAddress, revivalPatch)
        // Re-enter normal tracking. track() is idempotent — it won't clobber
        // the record we just upserted, it just kicks off the interval.
        await this.track(record.depositAddress, {
          l1TxHash: status.fundingTxHash,
          l1ChainId: record.l1ChainId,
          amount: revivalPatch.amount ?? record.amount,
          tokenSymbol: record.tokenSymbol,
        })
        revived++
      } catch (err) {
        console.warn(`[DepositTracking] revival check failed for ${record.depositAddress}:`, err)
      }
    }

    if (revived > 0) {
      console.log(`[DepositTracking] revived ${revived} deposit(s)`)
    }
  }

  /**
   * A record is expired when all of these hold:
   *   - phase is non-terminal and not already `expired`
   *   - no on-chain funding tx has been observed yet (fundingTxHash unset)
   *   - age exceeds DEPOSIT_TTL_MS
   *
   * The fundingTxHash gate is the important one: once the gateway's
   * SweepPoller has seen funds land, the record must never expire regardless
   * of how long the sweep/claim takes — that's a backend concern, not a
   * client abandonment case.
   */
  private isExpired(record: DepositRecord): boolean {
    if (isTerminalPhase(record.phase)) return false
    if (record.phase === "expired") return false
    if (record.fundingTxHash) return false
    return Date.now() - record.startTime > DEPOSIT_TTL_MS
  }

  /** Stop polling for a specific deposit. The store record is left in place. */
  stop(depositAddress: Address): void {
    const key = depositAddress.toLowerCase()
    const handle = this.polls.get(key)
    if (handle) {
      clearInterval(handle)
      this.polls.delete(key)
    }
    this.ticking.delete(key)
    this.pollFailures.delete(key)
  }

  /** Stop all active polls. Used for tests / teardown. */
  stopAll(): void {
    for (const handle of this.polls.values()) {
      clearInterval(handle)
    }
    this.polls.clear()
    this.ticking.clear()
    this.pollFailures.clear()
  }

  /**
   * Reset the singleton so the next `get()` rebinds with fresh config.
   * Stops all outstanding polls first so no tick runs against the old URL.
   * Mirrors `WithdrawalTrackingService.reset()`.
   *
   * The instance is cleared in a `finally` block so even if a future
   * teardown step in `stopAll()` throws, the singleton slot is still
   * released — caller's `reset() → get(newOptions)` sequence stays sound.
   */
  static reset(): void {
    const inst = DepositTrackingService.instance
    if (inst) {
      try {
        inst.stopAll()
      } finally {
        DepositTrackingService.instance = null
      }
    }
  }

  // ============================================================================
  // Internal
  // ============================================================================

  private async tick(depositAddress: Address): Promise<void> {
    const key = depositAddress.toLowerCase()

    // TTL gate: if the record has been sitting in a non-funded state for
    // longer than DEPOSIT_TTL_MS, stop polling and mark it expired. This
    // catches both fresh-expiry (the common path) and any record that
    // slipped past the resumeAll() prune.
    const pre = this.store.get(depositAddress)
    if (pre && this.isExpired(pre)) {
      console.log(`[DepositTracking] ${depositAddress} exceeded TTL, marking expired`)
      try {
        await this.store.upsert(depositAddress, { phase: "expired" })
      } catch (err) {
        console.warn(`[DepositTracking] failed to mark expired in tick: ${depositAddress}`, err)
      }
      this.stop(depositAddress)
      return
    }

    if (this.ticking.has(key)) return

    const failure = this.pollFailures.get(key)
    if (failure && Date.now() < failure.nextAttemptMs) return

    this.ticking.add(key)
    try {
      let status: GatewayDepositStatus
      try {
        const url = `${this.gatewayUrl}/deposit-status/${depositAddress}`
        const res = await fetchWithTimeout(url, POLL_FETCH_TIMEOUT_MS)
        if (!res.ok) {
          // 404 means the gateway hasn't seen this address yet — keep waiting.
          // SweepPoller stores addresses synchronously when generated, so 404
          // should be transient at worst.
          if (res.status === 404) {
            this.resetPollFailure(key)
            return
          }
          // The gateway proxies the relayer's job and translates errors into
          // in-band phase: "stalled" responses, so a 5xx here means the
          // gateway itself is unreachable. Mark the record stalled so the UI
          // reflects the issue, but keep polling with backoff — recovery is
          // handled by the gateway's reconcile loop once it comes back.
          console.warn(`[DepositTracking] ${depositAddress} → gateway HTTP ${res.status}`)
          await this.recordPollFailure(depositAddress, key, `Gateway HTTP ${res.status}`)
          return
        }
        status = (await res.json()) as GatewayDepositStatus
        this.resetPollFailure(key)
      } catch (err) {
        // Network error reaching the gateway entirely. Same handling as above.
        console.warn(`[DepositTracking] poll failed for ${depositAddress}:`, err)
        await this.recordPollFailure(
          depositAddress,
          key,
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
        //
        // SECURITY (deferred — out of scope for this PR, see review R1):
        // We trust the gateway here. The address flows into AddressBook with
        // `provenance: "deposit-attested"` (l1WalletContacts.ts), and from
        // there into the withdraw form pre-fill via
        // `walletThreadIdentity.walletAddressFull` -> `openForLinkedWallet`.
        // A compromised gateway can therefore inject an attacker-controlled
        // recipient into a withdraw the user is about to confirm. Future work:
        // (a) EIP-55 normalize via getAddress(); (b) verify against the L1
        // receipt by reading transaction.from for `status.fundingTxHash`
        // before accepting it.
        patch.walletAddress = status.fundingFromAddress
      }
      if (status.fundingAmount) {
        patch.fundingAmount = status.fundingAmount
        // Overwrite the user-facing amount with the actual on-chain transfer
        // amount (formatted to whole token units). For the EIP-681 path the
        // user's typed amount is just a hint — Coinbase Wallet lets them
        // change it before signing.
        try {
          patch.amount = formatUnits(BigInt(status.fundingAmount), this.tokenDecimals)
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
        if (
          updated.fundingFromAddress &&
          updated.phase !== "failed" &&
          updated.phase !== "expired"
        ) {
          await this.onFundingWalletDetected?.({
            address: updated.fundingFromAddress,
            walletName: updated.walletName,
            walletImageUrl: updated.walletImageUrl,
            walletProvider: updated.walletProvider,
            lastUsedAt: updated.endTime ?? updated.startTime,
          })
        }
        console.log(
          `[DepositTracking] ${depositAddress} → ${updated.phase}`,
          updated.jobId ? `(jobId=${updated.jobId})` : "",
        )
      } catch (err) {
        console.warn(`[DepositTracking] upsert failed for ${depositAddress}:`, err)
        return
      }

      if (isTerminalPhase(status.phase)) {
        console.log(
          `[DepositTracking] reached terminal phase ${status.phase}, stopping poll for ${depositAddress}`,
        )
        this.stop(depositAddress)
      }
    } finally {
      this.ticking.delete(key)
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

  private async recordPollFailure(
    depositAddress: Address,
    key: string,
    error: string,
  ): Promise<void> {
    const nextCount = (this.pollFailures.get(key)?.count ?? 0) + 1
    const delayMs = Math.min(POLL_BACKOFF_INITIAL_MS * 2 ** (nextCount - 1), POLL_BACKOFF_MAX_MS)
    this.pollFailures.set(key, {
      count: nextCount,
      nextAttemptMs: Date.now() + delayMs,
    })
    await this.markStalled(depositAddress, error)
  }

  private resetPollFailure(key: string): void {
    this.pollFailures.delete(key)
  }
}

function isTerminalPhase(phase: DepositPhase): boolean {
  return phase === "done" || phase === "failed"
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}
