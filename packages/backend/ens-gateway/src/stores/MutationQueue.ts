/**
 * MutationQueue — serializes async mutations so each awaits the previous one.
 *
 * Used by TagStore to guarantee atomic read-check-write sequences.
 */

export class MutationQueue {
  private tail: Promise<unknown> = Promise.resolve()

  /**
   * Enqueue a mutation function. It will not begin until every previously
   * enqueued function has settled (resolved or rejected).
   */
  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn)

    // Keep the chain alive regardless of outcome so future enqueues
    // still wait for this one to finish.
    this.tail = run.then(
      () => {},
      () => {},
    )

    return run
  }
}
