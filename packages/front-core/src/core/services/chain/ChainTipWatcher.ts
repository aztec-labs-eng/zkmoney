// Foregrounded L2 chain-state watcher and the reorg layer's only node poller. One tips call per
// tick feeds both consumers: divergence detection, which emits `reorg` with the divergence point N
// when the witness window can answer and `deep-reorg` ("run the full reconcile") when it can't,
// and the chain-state snapshot the ConfirmationTracker advances tiers from. External PXE anchor
// regressions feed in via reportAnchorRegression. While frozen it stands down entirely.

import type { L2Tips } from "@aztec/stdlib/block"
import type { L1RollupConstants } from "@aztec/stdlib/epoch-helpers"

/** Minimal node surface for chain-state watching. */
export interface ChainTipNodeLike {
  getChainTips(): Promise<L2Tips>
  getBlockHeader(n: number): Promise<{ number: number; hash: string } | undefined>
  /** Rollup constants; the poll cadence follows slotDuration. Omit to keep the default. */
  getL1Constants?(): Promise<Pick<L1RollupConstants, "slotDuration">>
}

export type ChainTipEvent = { type: "reorg"; divergence: number } | { type: "deep-reorg" }
export type ChainTipListener = (event: ChainTipEvent) => void

/**
 * Snapshots ride their own channel rather than the event union: they arrive every tick, and
 * folding them in would make every existing reorg subscriber filter a firehose.
 */
export type ChainStateListener = (tips: L2Tips) => void

export interface ChainTipWatcherOptions {
  node: ChainTipNodeLike
  /** Rolling header-window depth; default sized to cover an epoch prune. */
  windowDepth?: number
  /** Pins the cadence, skipping the slot-duration read. Tests and the e2e harness use it. */
  pollIntervalMs?: number
  /** Override for unit tests — defaults to `setInterval` / `clearInterval`. */
  scheduler?: {
    setInterval: (cb: () => void, ms: number) => unknown
    clearInterval: (handle: unknown) => void
  }
  /** Optional clock for tests; defaults to `Date.now`. */
  now?: () => number
}

const DEFAULT_WINDOW_DEPTH = 64
const DEFAULT_POLL_INTERVAL_MS = 10_000
/** Floor for the derived cadence, so a nonsense slot duration can't spin the poll into a hot loop. */
const MIN_DERIVED_POLL_INTERVAL_MS = 1_000

export class ChainTipWatcher {
  private static instance: ChainTipWatcher | null = null

  private node: ChainTipNodeLike | null = null
  private windowDepth = DEFAULT_WINDOW_DEPTH
  private pollIntervalMs = DEFAULT_POLL_INTERVAL_MS
  private scheduler: NonNullable<ChainTipWatcherOptions["scheduler"]> = {
    setInterval: (cb, ms) =>
      (globalThis as unknown as { setInterval: typeof setInterval }).setInterval(cb, ms),
    clearInterval: (handle) =>
      (globalThis as unknown as { clearInterval: typeof clearInterval }).clearInterval(
        handle as ReturnType<typeof setInterval>,
      ),
  }
  private now: () => number = Date.now

  /** block number → block hash. Sparse: one witness per poll, plus backfilled gaps. */
  private window = new Map<number, string>()
  private listeners = new Set<ChainTipListener>()
  private chainStateListeners = new Set<ChainStateListener>()
  private intervalHandle: unknown = null
  private running = false
  private frozen = false
  private tickInFlight = false
  private intervalPinned = false
  private cadenceResolved = false

  private constructor() {}

  /** First-call-wins singleton: first call must pass options; later calls ignore them. */
  static get(options?: ChainTipWatcherOptions): ChainTipWatcher {
    if (!ChainTipWatcher.instance) {
      ChainTipWatcher.instance = new ChainTipWatcher()
    }
    const inst = ChainTipWatcher.instance
    if (options && !inst.node) {
      inst.node = options.node
      if (options.windowDepth !== undefined) inst.windowDepth = options.windowDepth
      if (options.pollIntervalMs !== undefined) {
        inst.pollIntervalMs = options.pollIntervalMs
        inst.intervalPinned = true
      }
      if (options.scheduler) inst.scheduler = options.scheduler
      if (options.now) inst.now = options.now
    }
    return inst
  }

  /** Test-only reset. */
  static reset(): void {
    const inst = ChainTipWatcher.instance
    if (inst) {
      try {
        inst.stop()
      } finally {
        ChainTipWatcher.instance = null
      }
    }
  }

  subscribe(listener: ChainTipListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Every tick's tips snapshot, reorg or not. */
  subscribeChainState(listener: ChainStateListener): () => void {
    this.chainStateListeners.add(listener)
    return () => this.chainStateListeners.delete(listener)
  }

  start(): void {
    if (this.running) return
    if (!this.node) throw new Error("First call to ChainTipWatcher.get() requires options")
    this.running = true
    this.intervalHandle = this.scheduler.setInterval(() => this.tick(), this.pollIntervalMs)
    if (!this.intervalPinned) void this.adoptSlotCadence(this.node)
  }

  /**
   * Detection is gated by block production, so the useful cadence is the network's slot time.
   * Rollup constants are fixed per rollup: read once, and keep the default on any failure.
   */
  private async adoptSlotCadence(node: ChainTipNodeLike): Promise<void> {
    if (this.cadenceResolved) return
    this.cadenceResolved = true
    let seconds: number | undefined
    try {
      seconds = (await node.getL1Constants?.())?.slotDuration
    } catch (err) {
      console.warn("[ChainTipWatcher] slot duration read failed; keeping the default poll:", err)
      return
    }
    if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return
    const derived = Math.max(MIN_DERIVED_POLL_INTERVAL_MS, Math.round(seconds * 1000))
    if (!this.running || derived === this.pollIntervalMs) return
    this.pollIntervalMs = derived
    this.scheduler.clearInterval(this.intervalHandle)
    this.intervalHandle = this.scheduler.setInterval(() => this.tick(), derived)
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    this.scheduler.clearInterval(this.intervalHandle)
    this.intervalHandle = null
  }

  /** Freeze stand-down: while frozen, no polling and no emits. */
  setFrozen(frozen: boolean): void {
    this.frozen = frozen
  }

  /** External trigger: PXE anchor observed to regress across a sync. */
  reportAnchorRegression(anchorBlock?: number): void {
    if (!this.running || this.frozen) return
    if (anchorBlock !== undefined) {
      this.dropAbove(anchorBlock - 1)
      this.emit({ type: "reorg", divergence: anchorBlock })
    } else {
      this.window.clear()
      this.emit({ type: "deep-reorg" })
    }
  }

  private async tick(): Promise<void> {
    if (this.tickInFlight || !this.running || this.frozen || !this.node) return
    this.tickInFlight = true
    try {
      await this.checkTip(this.node)
    } catch (err) {
      console.warn("[ChainTipWatcher] tick failed:", err)
    } finally {
      this.tickInFlight = false
    }
  }

  private async checkTip(node: ChainTipNodeLike): Promise<void> {
    const tips = await node.getChainTips()
    const proposed = tips.proposed
    if (!proposed) return
    const tip = proposed.number
    const provenTip = tips.proven?.block?.number

    if (this.window.size === 0) {
      // cold: seed at the tip without emitting a reorg
      this.window.set(tip, proposed.hash)
      this.emitChainState(tips)
      return
    }
    const heights = [...this.window.keys()]
    const floor = Math.min(...heights)
    const last = Math.max(...heights)
    if (tip < floor) {
      await this.reseed(node, tip, proposed.hash)
      this.emitChainState(tips)
      return
    }
    // Only stored heights are witnesses; the window is sparse, so walk them rather than every
    // height. The most recent witness matches on a linear chain, making this one header fetch.
    const base = Math.min(tip, last)
    let match = -1
    for (const h of heights.filter((h) => h <= base).sort((a, b) => b - a)) {
      const header = await node.getBlockHeader(h)
      if (header && header.hash === this.window.get(h)) {
        match = h
        break
      }
    }
    if (match === -1) {
      // divergence exceeds the window
      await this.reseed(node, tip, proposed.hash)
      this.emitChainState(tips)
      return
    }
    if (match < base || tip < last) {
      this.dropAbove(match)
      this.emit({ type: "reorg", divergence: match + 1 })
    }
    await this.extend(node, tip, proposed.hash, provenTip)
    this.emitChainState(tips)
  }

  private async reseed(node: ChainTipNodeLike, tip: number, tipHash?: string): Promise<void> {
    this.emit({ type: "deep-reorg" })
    this.window.clear()
    if (tipHash !== undefined) {
      this.window.set(tip, tipHash)
      return
    }
    const header = await node.getBlockHeader(tip)
    if (header) this.window.set(tip, header.hash)
  }

  /**
   * Record the tip witness, backfilling any heights skipped since the last poll. At slot cadence
   * the chain advances one block and nothing is backfilled; a gap only opens when the app falls
   * behind, and filling it keeps a later divergence reporting a precise point instead of walking
   * back to the previous poll's witness. Bounded below by the proven tip, which cannot reorg,
   * and by one window depth.
   */
  private async extend(
    node: ChainTipNodeLike,
    tip: number,
    tipHash: string | undefined,
    provenTip: number | undefined,
  ): Promise<void> {
    const last = Math.max(...this.window.keys())
    if (tip > last + 1) {
      let from = Math.max(last + 1, tip - this.windowDepth + 1)
      if (provenTip !== undefined) from = Math.max(from, provenTip)
      for (let h = from; h < tip; h++) {
        const header = await node.getBlockHeader(h)
        if (!header) break
        this.window.set(h, header.hash)
      }
    }
    if (tipHash !== undefined) {
      this.window.set(tip, tipHash)
    } else {
      const header = await node.getBlockHeader(tip)
      if (header) this.window.set(tip, header.hash)
    }
    for (const h of [...this.window.keys()]) {
      if (h <= tip - this.windowDepth) this.window.delete(h)
    }
  }

  private dropAbove(height: number): void {
    for (const h of [...this.window.keys()]) {
      if (h > height) this.window.delete(h)
    }
  }

  private emit(event: ChainTipEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (err) {
        console.warn("[ChainTipWatcher] listener threw:", err)
      }
    }
  }

  private emitChainState(tips: L2Tips): void {
    for (const listener of this.chainStateListeners) {
      try {
        listener(tips)
      } catch (err) {
        console.warn("[ChainTipWatcher] chain-state listener threw:", err)
      }
    }
  }
}
