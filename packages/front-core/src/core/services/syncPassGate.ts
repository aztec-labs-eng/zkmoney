/**
 * Gate for a polling loop's passes: `run` skips a pass while quiesced, and `quiesce` resolves once
 * every pass in flight has finished, so the caller may then reset the state the passes read and
 * write. `resume` reopens the gate.
 */
export class SyncPassGate {
  private quiesced = false
  private readonly inFlight = new Set<Promise<unknown>>()

  /** Runs `pass`, or resolves to null without calling it while quiesced. */
  async run<T>(pass: () => Promise<T>): Promise<T | null> {
    if (this.quiesced) return null
    const running = pass()
    this.inFlight.add(running)
    try {
      return await running
    } finally {
      this.inFlight.delete(running)
    }
  }

  /** Refuses new passes and waits for those in flight, whether they resolve or reject. */
  async quiesce(): Promise<void> {
    this.quiesced = true
    await Promise.allSettled(this.inFlight)
  }

  resume(): void {
    this.quiesced = false
  }
}
