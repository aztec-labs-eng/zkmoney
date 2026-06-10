/**
 * Sweeper — a fully isolated, independent L1 sweep relayer.
 *
 * Built on `SweepManager` ALONE (pure L1 — no PXE, no L2 account, no claim, no
 * TEE), fed by the gateway's public `/pending-sweeps` feed, sweeping funded
 * deposits with its OWN EOA.
 *
 * Funding detection is **event-driven**: a per-relayer `Transfer` subscription
 * (`subscribeFunding`) fires the rendezvous decision the instant a watched
 * deposit is funded. The periodic feed-refresh `tick()` is the reconcile safety
 * net — it ingests newly-minted intents, catches funding that arrived before an
 * intent was ingested, and re-checks backups for steal-on-timeout.
 *
 * Coordination is leaderless **rendezvous hashing** (§3): the primary (rank 0)
 * sweeps immediately; a rank-k backup waits `k · stealTimeoutMs` and only sweeps
 * if the chain still shows the deposit unswept. CREATE2 dedup is the backstop:
 * any accidental double-attempt reverts harmlessly.
 *
 * The claim is NOT this instance's concern (§0/§7): the sweep leaves the L1→L2
 * message for lazy self-claim. It never writes L2, never holds secrets.
 *
 * Deps are injected so the logic is unit-testable without a chain.
 */

import type { Logger } from "@aztec/foundation/log"
import type { SweepManager } from "@obsidion/l1-bridge"
import type { Address } from "viem"
import type { PendingSweepIntent } from "./PendingSweepsClient.js"
import type { Unsubscribe } from "./fundingWatcher.js"
import { rankOf } from "./rendezvous.js"

const DEFAULT_STEAL_TIMEOUT_MS = 20_000

export interface SweeperDeps {
  /** Pure-L1 sweep engine, pre-wired with this instance's relayer EOA. */
  sweepManager: SweepManager
  /** Pull the current unswept intents (the gateway /pending-sweeps feed). */
  fetchIntents: () => Promise<PendingSweepIntent[]>
  /**
   * Subscribe to funding events; the handler is called with the funded `to`
   * address. Returns an unsubscribe. Optional — when omitted the sweeper is
   * poll-only (the reconcile tick is then the sole trigger).
   */
  subscribeFunding?: (onFunded: (to: Address) => void) => Unsubscribe
  logger: Logger
  /** Short label for logs — distinguishes instances (typically the EOA). */
  label: string
  /** ms between reconcile ticks (feed refresh + backup re-check + catch-up). */
  pollIntervalMs: number
  /**
   * Minimum on-chain balance (raw token units) before a deposit is worth
   * sweeping. Guards against deploying a near-empty StealthDeposit, which would
   * burn the single-use address (decentralized-relayer.md §12). Default 1n.
   */
  minSweepBalance?: bigint

  // ── Rendezvous (optional; single-instance when omitted) ──────────────────
  /** This instance's EOA — its rendezvous identity. */
  selfEoa?: Address
  /** All sweeper EOAs in the set, including self. ≤1 ⇒ single-instance. */
  relayerSet?: Address[]
  /** Backup steal delay per rank (ms): a rank-k backup waits k·this. Default 20000. */
  stealTimeoutMs?: number
  /** Injectable clock (tests). Default Date.now. */
  now?: () => number
}

export class Sweeper {
  private timer: ReturnType<typeof setInterval> | null = null
  private unsub: Unsubscribe | null = null
  private ticking = false
  /** Current pending intents keyed by lowercased depositAddress (the watch set). */
  private watchSet = new Map<string, PendingSweepIntent>()
  /** Deposits already swept (or confirmed swept by a peer) — permanent done-marker. */
  private readonly handled = new Set<string>()
  /** Deposits with a `consider` in flight — guards the event trigger and the
   *  reconcile tick from double-submitting the same deposit on one EOA. */
  private readonly inProgress = new Set<string>()
  /** When this instance first saw a deposit funded — the backup steal clock (§3). */
  private readonly firstSeenFunded = new Map<string, number>()

  constructor(private readonly deps: SweeperDeps) {}

  start(): void {
    if (this.timer) return
    this.deps.logger.info(
      `[Sweeper ${this.deps.label}] starting (reconcile=${this.deps.pollIntervalMs}ms, set=${
        this.deps.relayerSet?.length ?? 1
      }, detection=${this.deps.subscribeFunding ? "event+reconcile" : "poll"})`,
    )
    // Initial feed load populates the watch set before events arrive.
    void this.tick()
    if (this.deps.subscribeFunding) {
      this.unsub = this.deps.subscribeFunding((to) => {
        void this.onFunding(to)
      })
    }
    this.timer = setInterval(() => void this.tick(), this.deps.pollIntervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.unsub) {
      this.unsub()
      this.unsub = null
    }
    this.deps.logger.info(`[Sweeper ${this.deps.label}] stopped`)
  }

  /**
   * Reconcile pass: refresh the watch set from the feed, then consider every
   * pending intent. Catches newly-minted deposits, pre-ingest funding, and
   * backups whose steal timer is now due. Rebuilds the watch set from the
   * current feed so swept deposits (dropped by the gateway) age out.
   */
  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const intents = await this.deps.fetchIntents()
      this.watchSet = new Map(intents.map((i) => [i.depositAddress.toLowerCase(), i]))
      // Bound in-memory state to the live feed: forget deposits the gateway has
      // dropped (swept + aged out). They never reappear, so we won't reconsider
      // them, and the chain is the real dedup. Keeps `handled`/`firstSeenFunded`
      // O(pending), not O(total-ever-swept).
      for (const key of this.handled) if (!this.watchSet.has(key)) this.handled.delete(key)
      for (const key of this.firstSeenFunded.keys()) {
        if (!this.watchSet.has(key)) this.firstSeenFunded.delete(key)
      }
      for (const intent of intents) {
        await this.consider(intent)
      }
    } catch (err) {
      this.deps.logger.warn(`[Sweeper ${this.deps.label}] tick failed: ${errMsg(err)}`)
    } finally {
      this.ticking = false
    }
  }

  /** Event-driven trigger: a Transfer landed; sweep if it's a watched deposit. */
  private async onFunding(to: Address): Promise<void> {
    const intent = this.watchSet.get(to.toLowerCase())
    if (!intent) return // not a deposit we track (or not ingested yet — tick catches it)
    await this.consider(intent)
  }

  private async consider(intent: PendingSweepIntent): Promise<void> {
    const { depositAddress, salt, recipientHash, refundAddress } = intent
    const key = depositAddress.toLowerCase()
    // Permanent done, or already being worked on this moment (event + tick race).
    if (this.handled.has(key) || this.inProgress.has(key)) return
    this.inProgress.add(key)

    const sm = this.deps.sweepManager
    try {
      // Already swept (by us, a peer, the eager relayer, or a third party)?
      if (await sm.isAlreadyDeployed(depositAddress)) {
        this.handled.add(key)
        this.firstSeenFunded.delete(key)
        return
      }

      // Funded yet, and above the dust floor?
      const balance = await sm.getDepositBalance(depositAddress)
      const floor = this.deps.minSweepBalance ?? 1n
      if (balance < floor) return // not funded — reconsider on the next event/tick

      // Rendezvous gate. Primary (rank 0) is due immediately; a rank-k backup is
      // due only after k·stealTimeoutMs from when THIS instance first saw it
      // funded. The reconcile tick re-checks backups until due.
      const clock = (this.deps.now ?? Date.now)()
      if (!this.firstSeenFunded.has(key)) this.firstSeenFunded.set(key, clock)
      const rank = this.rankFor(depositAddress)
      const dueAfterMs = rank * (this.deps.stealTimeoutMs ?? DEFAULT_STEAL_TIMEOUT_MS)
      if (clock - this.firstSeenFunded.get(key)! < dueAfterMs) return // not our turn yet

      this.handled.add(key) // claim before submitting
      const role = rank === 0 ? "primary" : `backup#${rank}`
      this.deps.logger.info(
        `[Sweeper ${this.deps.label}] sweeping ${depositAddress} as ${role} (balance=${balance})`,
      )
      const result = await sm.submitSweep(salt, recipientHash, refundAddress)
      this.deps.logger.info(
        `[Sweeper ${this.deps.label}] swept ${depositAddress} tx=${result.txHash} amount=${result.amount}`,
      )
    } catch (err) {
      // Expected racing case: a peer's deploy landed first, so ours reverts.
      // Confirm and treat as a clean no-op.
      if (await this.alreadySwept(depositAddress)) {
        this.deps.logger.info(
          `[Sweeper ${this.deps.label}] ${depositAddress} already swept by a peer — skipping`,
        )
      } else {
        // Genuine failure — drop the local claim so a later event/tick retries.
        this.handled.delete(key)
        this.deps.logger.warn(
          `[Sweeper ${this.deps.label}] sweep ${depositAddress} failed: ${errMsg(err)}`,
        )
      }
    } finally {
      this.inProgress.delete(key)
    }
  }

  private rankFor(depositAddress: Address): number {
    const set = this.deps.relayerSet ?? []
    const self = this.deps.selfEoa
    if (set.length <= 1 || !self) return 0
    return rankOf(self, set, depositAddress)
  }

  private async alreadySwept(depositAddress: Address): Promise<boolean> {
    try {
      return await this.deps.sweepManager.isAlreadyDeployed(depositAddress)
    } catch {
      return false
    }
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
