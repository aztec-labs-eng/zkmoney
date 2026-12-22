export class AnchorGate {
  private leases = 0
  private exclusiveJobs = 0
  private jobs: Promise<unknown> = Promise.resolve()
  private onDrained: Array<() => void> = []
  private onJobsDone: Array<() => void> = []
  private nextAdvance?: Promise<void>

  async lease<T>(read: () => Promise<T>): Promise<T> {
    while (this.exclusiveJobs > 0) await new Promise<void>((r) => this.onJobsDone.push(r))
    this.leases++
    try {
      return await read()
    } finally {
      if (--this.leases === 0) for (const wake of this.onDrained.splice(0)) wake()
    }
  }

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

  advance(sync: () => Promise<void>): Promise<void> {
    this.nextAdvance ??= this.exclusive(() => {
      this.nextAdvance = undefined
      return sync()
    })
    return this.nextAdvance
  }
}
