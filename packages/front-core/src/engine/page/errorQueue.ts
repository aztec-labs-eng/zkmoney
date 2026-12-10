/**
 * The failures a page shows one at a time: the one on screen, then up to three waiting behind it,
 * so a failure that arrives while another is shown never replaces it. The page builds one before
 * anything can fail, so a failure raised before its front can show one waits here.
 */
import { memoryStore, type ReadonlyStore } from "../store/store"

/** Failures that wait behind the one on screen; a failure past them is dropped. */
const WAITING = 3

export type ErrorQueueEvent<T> = { type: "raised"; failure: T } | { type: "dismissed" }

/** The queue after `event`; undefined when it does not apply. */
export function errorQueueTransition<T>(
  queue: readonly T[],
  event: ErrorQueueEvent<T>,
): readonly T[] | undefined {
  switch (event.type) {
    case "raised":
      return queue.length > WAITING ? undefined : [...queue, event.failure]
    case "dismissed":
      return queue.length === 0 ? undefined : queue.slice(1)
  }
}

export interface ErrorQueue<T> {
  /** The failure on screen first, then the ones waiting, oldest first. */
  readonly shown: ReadonlyStore<readonly T[]>
  raise(failure: T): void
  /** Closes the failure on screen; the next one waiting takes its place. */
  dismiss(): void
}

export function errorQueue<T>(): ErrorQueue<T> {
  const queue = memoryStore<readonly T[]>([])
  const apply = (event: ErrorQueueEvent<T>) => {
    const next = errorQueueTransition(queue.get(), event)
    if (next) queue.set(next)
  }
  return {
    shown: queue.readonly,
    raise: (failure) => apply({ type: "raised", failure }),
    dismiss: () => apply({ type: "dismissed" }),
  }
}
