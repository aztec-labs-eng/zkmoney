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

type Round = {
  promise: Promise<{ block: number }>
  resolve: (value: { block: number }) => void
  reject: (error: unknown) => void
  timer: ReturnType<typeof setTimeout>
}

export class ChainCoordinator {
  private queue = new SerialQueue()
  private active = new Map<string, { jumps: boolean; closing: boolean }>()
  private lastMine = 0
  /** Jump suites held at the shared jump, with the seconds each asked for. */
  private waiting = new Map<string, number>()
  private jumped = new Set<string>()
  private missed = new Set<string>()
  private round?: Round

  constructor(
    private chain: {
      block(): Promise<number>
      mine(): Promise<void>
      warp(seconds: number): Promise<void>
    },
    private intervalMs = 2000,
    /** How long the first suite at the shared jump waits for the others. */
    private jumpDeadlineMs = 180_000,
  ) {}

  activate(id: string, jumps = false) {
    if (this.active.has(id)) throw new Error("Suite already active")
    this.active.set(id, { jumps, closing: false })
  }
  beginDeactivate(id: string) {
    const state = this.active.get(id)
    if (!state) return
    state.closing = true
    this.waiting.delete(id)
    this.releaseIfAllWaiting()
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

  /**
   * Holds a jump suite until every active jump suite is waiting here, or until the deadline after
   * the first arrival. Then the chain moves once, by the most any waiting suite asked for: at least
   * that many seconds past each request. A suite still short of its jump at the deadline missed it.
   */
  async jump(id: string, seconds: number) {
    const state = this.active.get(id)
    if (!state?.jumps || state.closing) throw new Error("Only an active jump suite may move time")
    if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 7200)
      throw new Error("Invalid time advance")
    if (this.missed.has(id)) throw new Error(`${id} missed the shared jump`)
    if (this.jumped.has(id) || this.waiting.has(id)) throw new Error(`${id} moves time once`)
    this.waiting.set(id, seconds)
    this.round ??= this.openRound()
    const { promise } = this.round
    this.releaseIfAllWaiting()
    return promise
  }

  private openRound(): Round {
    let resolve!: Round["resolve"]
    let reject!: Round["reject"]
    const promise = new Promise<{ block: number }>((res, rej) => {
      resolve = res
      reject = rej
    })
    promise.catch(() => {})
    const timer = setTimeout(() => void this.releaseRound(), this.jumpDeadlineMs)
    timer.unref()
    return { promise, resolve, reject, timer }
  }

  private holding() {
    return [...this.active].filter(([id, s]) => s.jumps && !s.closing && !this.waiting.has(id))
  }

  private releaseIfAllWaiting() {
    if (this.round && this.holding().length === 0) void this.releaseRound()
  }

  private async releaseRound() {
    const round = this.round
    if (!round) return
    this.round = undefined
    clearTimeout(round.timer)
    const seconds = Math.max(0, ...this.waiting.values())
    // With no waiter left there is no jump, so nobody missed one.
    if (seconds > 0) for (const [id] of this.holding()) this.missed.add(id)
    for (const id of this.waiting.keys()) this.jumped.add(id)
    this.waiting.clear()
    try {
      round.resolve(
        await this.queue.run(async () => {
          if (seconds > 0) await this.chain.warp(seconds)
          return { block: await this.chain.block() }
        }),
      )
    } catch (error) {
      round.reject(error)
    }
  }
}

/** Keeps fixture admission and chain registration on one lifecycle with safe teardown ordering. */
export class SuiteLifecycle {
  private activity = new SuiteActivity()

  constructor(private chain: ChainCoordinator) {}

  activate(id: string, jumps = false) {
    this.chain.activate(id, jumps)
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
    // Stop pending progress at its next active check and stop holding the shared jump; the suite
    // stays registered until every in-flight operation drains.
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
 * direction is bounded. Returns the drift in seconds.
 */
export function assertSafeChainDrift(
  chainTimestamp: number,
  nowSeconds: number,
  maxAheadSeconds = 20 * 3600,
): number {
  const drift = chainTimestamp - nowSeconds
  if (drift > maxAheadSeconds) throw new Error(`Unsafe chain/browser date drift: ${drift}s`)
  return drift
}
