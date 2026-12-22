import { memoryStore, type ReadonlyStore } from "../store/store"

const WAITING = 3

export type ErrorQueueEvent<T> = { type: "raised"; failure: T } | { type: "dismissed" }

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
  readonly shown: ReadonlyStore<readonly T[]>
  raise(failure: T): void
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
