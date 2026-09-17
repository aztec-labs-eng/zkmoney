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

export class ChainCoordinator {
  private queue = new SerialQueue()
  private active = new Map<string, string>()
  private lastMine = 0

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
    if (phase === "expiry" ? this.active.size > 0 : [...this.active.values()].includes("expiry"))
      throw new Error("Expiry scenario requires exclusive access")
    this.active.set(id, phase)
  }
  deactivate(id: string) {
    this.active.delete(id)
  }
  settled() {
    return this.queue.run(async () => {})
  }
  assertActive(id: string) {
    if (!this.active.has(id)) throw new Error(`Inactive suite ${id}`)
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
        await this.chain.mine()
        block = await this.chain.block()
      }
      return { block }
    })
  }

  warp(id: string, seconds: number) {
    return this.queue.run(async () => {
      if (this.active.size !== 1 || this.active.get(id) !== "expiry")
        throw new Error("Only the exclusive expiry suite may warp time")
      if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 7200)
        throw new Error("Invalid time advance")
      await this.chain.warp(seconds)
      return { block: await this.chain.block() }
    })
  }
}

export const CANARY_SUITES = ["onboarding-claim", "bridge-deposit"]

/** Hands each ordinary suite to exactly one lane; a retried request ID gets its original answer. */
export class SuiteQueue {
  private claims = new Map<string, string | null>()
  constructor(private pending: string[]) {}
  claim(requestId: string): string | null {
    if (this.claims.has(requestId)) return this.claims.get(requestId)!
    const suite = this.pending.shift() ?? null
    this.claims.set(requestId, suite)
    return suite
  }
}
