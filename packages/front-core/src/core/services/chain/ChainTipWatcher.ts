// Foregrounded L2 tip watcher. Keeps a rolling block-number→hash window, polls the tip,
// and emits one event per detected divergence: `reorg` with the divergence point N when the
// window can answer, `deep-reorg` ("run the full reconcile") when it can't (R19). External
// PXE anchor regressions feed in via reportAnchorRegression. While frozen (R20) it stands
// down entirely. No @aztec imports — platform layers adapt a real node to ChainTipNodeLike.

/** Minimal node surface for tip watching. */
export interface ChainTipNodeLike {
  getBlockNumber(): Promise<number>
  getBlockHeader(n: number): Promise<{ number: number; hash: string } | undefined>
}

export type ChainTipEvent = { type: "reorg"; divergence: number } | { type: "deep-reorg" }
export type ChainTipListener = (event: ChainTipEvent) => void

export interface ChainTipWatcherOptions {
  node: ChainTipNodeLike
  /** Rolling header-window depth; default sized to cover an epoch prune. */
  windowDepth?: number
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

  /** block number → block hash */
  private window = new Map<number, string>()
  private listeners = new Set<ChainTipListener>()
  private intervalHandle: unknown = null
  private running = false
  private frozen = false
  private tickInFlight = false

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
      if (options.pollIntervalMs !== undefined) inst.pollIntervalMs = options.pollIntervalMs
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

  start(): void {
    if (this.running) return
    if (!this.node) throw new Error("First call to ChainTipWatcher.get() requires options")
    this.running = true
    this.intervalHandle = this.scheduler.setInterval(() => this.tick(), this.pollIntervalMs)
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    this.scheduler.clearInterval(this.intervalHandle)
    this.intervalHandle = null
  }

  /** R20 freeze stand-down: while frozen, no polling and no emits. */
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
    const tip = await node.getBlockNumber()
    if (this.window.size === 0) {
      // cold: seed at the tip without emitting
      await this.seed(node, tip)
      return
    }
    const heights = [...this.window.keys()]
    const floor = Math.min(...heights)
    const last = Math.max(...heights)
    if (tip < floor) {
      this.emit({ type: "deep-reorg" })
      this.window.clear()
      await this.seed(node, tip)
      return
    }
    // walk back from min(tip, last) to the highest stored height whose hash still matches
    const base = Math.min(tip, last)
    let match = -1
    for (let h = base; h >= floor; h--) {
      const header = await node.getBlockHeader(h)
      if (header && header.hash === this.window.get(h)) {
        match = h
        break
      }
    }
    if (match === -1) {
      // divergence exceeds the window
      this.emit({ type: "deep-reorg" })
      this.window.clear()
      await this.seed(node, tip)
      return
    }
    if (match < base || tip < last) {
      this.dropAbove(match)
      this.emit({ type: "reorg", divergence: match + 1 })
    }
    await this.extend(node, tip)
  }

  private async seed(node: ChainTipNodeLike, tip: number): Promise<void> {
    const header = await node.getBlockHeader(tip)
    if (header) this.window.set(tip, header.hash)
  }

  /** Fetch and store headers from the top of the window up to tip, then prune to depth. */
  private async extend(node: ChainTipNodeLike, tip: number): Promise<void> {
    const from = this.window.size === 0 ? tip : Math.max(...this.window.keys()) + 1
    // clamp: a long-background gap backfills at most one window, never every intermediate block
    const start = Math.max(from, tip - this.windowDepth + 1)
    for (let h = start; h <= tip; h++) {
      const header = await node.getBlockHeader(h)
      if (!header) break
      this.window.set(h, header.hash)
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
}
