/** Serializes mutations while letting failed operations release the queue. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work)
    this.tail = result.catch(() => {})
    return result
  }
}

export class Once {
  private requests = new Map<string, { payload: string; result: Promise<unknown> }>()
  run<T>(id: string, payload: unknown, work: () => Promise<T>): Promise<T> {
    const serialized = JSON.stringify(payload)
    const previous = this.requests.get(id)
    if (previous) {
      if (previous.payload !== serialized)
        throw new Error("Idempotency ID reused with different input")
      return previous.result as Promise<T>
    }
    const result = Promise.resolve().then(work)
    this.requests.set(id, { payload: serialized, result })
    return result
  }
}

/** Stops new work for a suite and lets teardown wait only for that suite's in-flight operations. */
export class SuiteActivity {
  private suites = new Map<string, { closing: boolean; pending: Set<Promise<unknown>> }>()

  activate(id: string) {
    if (this.suites.has(id)) throw new Error(`Suite activity already exists for ${id}`)
    this.suites.set(id, { closing: false, pending: new Set() })
  }

  run<T>(id: string, work: () => Promise<T>): Promise<T> {
    const state = this.suites.get(id)
    if (!state || state.closing) throw new Error(`Suite ${id} is not accepting fixture operations`)
    const result = Promise.resolve().then(work)
    state.pending.add(result)
    void result.then(
      () => state.pending.delete(result),
      () => state.pending.delete(result),
    )
    return result
  }

  async deactivate(id: string) {
    const state = this.suites.get(id)
    if (!state) return
    state.closing = true
    await Promise.allSettled([...state.pending])
    this.suites.delete(id)
  }
}

/** The node refuses a block whose slot ended while it built; the refused block never lands. */
const EXPIRED_SLOT = /Checkpoint or block for slot \d+ is expired/
const SLOT_REFUSALS = 2
/** A day, which refills a wallet's sponsored allowance: the longest advance a suite needs. */
const MAX_WARP_SECONDS = 86_400
/** How far mined blocks may put the chain ahead of the browser clock. */
const MAX_AHEAD_SECONDS = 20 * 3600

export class ChainCoordinator {
  private queue = new SerialQueue()
  private active = new Map<string, { phase: string; closing: boolean }>()
  private lastMine = 0
  /** The seconds that suites advanced the chain by, besides the blocks they mined. */
  warpedSeconds = 0

  constructor(
    private chain: {
      block(): Promise<number>
      mine(): Promise<void>
      warp(seconds: number): Promise<void>
    },
    private intervalMs = 2000,
  ) {}

  activate(id: string, phase: string) {
    if (this.active.has(id)) throw new Error("Suite already active")
    const expiryActive = [...this.active.values()].some((state) => state.phase === "expiry")
    if (phase === "expiry" && this.active.size > 0)
      throw new Error("Expiry suite cannot start while another suite is active")
    if (phase !== "expiry" && expiryActive)
      throw new Error("Ordinary suite cannot start while an expiry suite is active")
    this.active.set(id, { phase, closing: false })
  }
  beginDeactivate(id: string) {
    const state = this.active.get(id)
    if (state) state.closing = true
  }
  deactivate(id: string) {
    this.active.delete(id)
  }
  assertActive(id: string) {
    const state = this.active.get(id)
    if (!state || state.closing) throw new Error(`Inactive suite ${id}`)
  }

  /** The tip, unqueued. A read costs no chain time, and callers set a progress target from it. */
  block() {
    return this.chain.block()
  }

  progress(id: string, after: number, count: number) {
    this.assertActive(id)
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 10
    )
      throw new Error("Invalid progress request")
    return this.queue.run(async () => {
      const deadline = Date.now() + 120_000
      let block = await this.chain.block()
      let refusals = 0
      if (after > block) throw new Error("Progress request is ahead of the chain")
      while (block < after + count) {
        this.assertActive(id)
        if (Date.now() > deadline) throw new Error("Chain made no progress in 120 seconds")
        await new Promise((r) =>
          setTimeout(r, Math.max(0, this.lastMine + this.intervalMs - Date.now())),
        )
        block = await this.chain.block()
        if (block >= after + count) break
        this.lastMine = Date.now()
        try {
          await this.chain.mine()
        } catch (error) {
          if (!EXPIRED_SLOT.test(String(error)) || ++refusals > SLOT_REFUSALS) throw error
        }
        block = await this.chain.block()
      }
      return { block }
    })
  }

  warp(id: string, seconds: number) {
    return this.queue.run(async () => {
      const state = this.active.get(id)
      if (this.active.size !== 1 || state?.phase !== "expiry" || state.closing)
        throw new Error("Only the exclusive expiry suite may warp time")
      if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > MAX_WARP_SECONDS)
        throw new Error("Invalid time advance")
      await this.chain.warp(seconds)
      this.warpedSeconds += seconds
      return { block: await this.chain.block() }
    })
  }
}

/** Keeps fixture admission and chain exclusivity on one lifecycle with safe teardown ordering. */
export class SuiteLifecycle {
  private activity = new SuiteActivity()

  constructor(private chain: ChainCoordinator) {}

  activate(id: string, phase: string) {
    this.chain.activate(id, phase)
    try {
      this.activity.activate(id)
    } catch (error) {
      this.chain.deactivate(id)
      throw error
    }
  }

  run<T>(id: string, work: () => Promise<T>) {
    return this.activity.run(id, work)
  }

  async deactivate(id: string) {
    // Stop pending progress at its next active check, but retain the suite's chain reservation
    // until every in-flight operation drains. Releasing it earlier could let an expiry suite warp
    // while an old deposit or funding request is still mutating the chain.
    this.chain.beginDeactivate(id)
    try {
      await this.activity.deactivate(id)
    } finally {
      this.chain.deactivate(id)
    }
  }
}

/**
 * An idle chain sits behind wall time by construction: anvil stamps the next block with the clock
 * when it is mined. Only a chain ahead of the browser clock endangers expiry logic, so only that
 * direction is bounded, on top of the `warpedSeconds` that exclusive suites asked for. Returns the
 * drift in seconds.
 */
export function assertSafeChainDrift(
  chainTimestamp: number,
  nowSeconds: number,
  warpedSeconds = 0,
): number {
  const drift = chainTimestamp - nowSeconds
  if (drift > MAX_AHEAD_SECONDS + warpedSeconds)
    throw new Error(`Unsafe chain/browser date drift: ${drift}s`)
  return drift
}
