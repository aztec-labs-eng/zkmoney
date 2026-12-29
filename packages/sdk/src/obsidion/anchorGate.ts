/**
 * Orders the PXE work that moves its anchor against the reads that need the anchor to stay put.
 *
 * Moving the PXE anchor wipes its contract-sync cache, so the next read runs note discovery again.
 * A lease holds the anchor for the reads inside it. An exclusive job, such as a sync, runs only once
 * no lease is open. Leases that arrive while an exclusive job waits queue behind it, so a reader
 * that needs a newer block is never starved.
 *
 * A lease's read must not open another lease or start an exclusive job: the job would wait for the
 * outer lease, and the outer lease for the job.
 */
export class AnchorGate {
  private leases = 0
  /** Exclusive jobs queued or running. Leases wait while there are any. */
  private exclusiveJobs = 0
  private jobs: Promise<unknown> = Promise.resolve()
  private onDrained: Array<() => void> = []
  private onJobsDone: Array<() => void> = []
  /** The advance that waits to start, which an advance asked for meanwhile joins. */
  private nextAdvance?: Promise<void>

  /** Whether a lease holds the anchor: an advance started now would wait for it. */
  get leased(): boolean {
    return this.leases > 0
  }

  /** Runs `read` while the anchor holds. */
  async lease<T>(read: () => Promise<T>): Promise<T> {
    while (this.exclusiveJobs > 0) await new Promise<void>((r) => this.onJobsDone.push(r))
    this.leases++
    try {
      return await read()
    } finally {
      if (--this.leases === 0) for (const wake of this.onDrained.splice(0)) wake()
    }
  }

  /** Runs `job` once no lease is open, one job at a time. */
  exclusive<T>(job: () => Promise<T>): Promise<T> {
    this.exclusiveJobs++
    const run = this.jobs.then(async () => {
      while (this.leases > 0) await new Promise<void>((r) => this.onDrained.push(r))
      return job()
    })
    this.jobs = run.catch(() => undefined)
    return run.finally(() => {
      if (--this.exclusiveJobs === 0) for (const wake of this.onJobsDone.splice(0)) wake()
    })
  }

  /** `sync` as an exclusive job that starts after this call. Calls before it starts share it. */
  advance(sync: () => Promise<void>): Promise<void> {
    this.nextAdvance ??= this.exclusive(() => {
      this.nextAdvance = undefined
      return sync()
    })
    return this.nextAdvance
  }
}
