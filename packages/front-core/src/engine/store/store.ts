export interface ReadonlyStore<T> {
  get(): T
  subscribe(listener: () => void): () => void
}

export interface Store<T> extends ReadonlyStore<T> {
  set(next: T): void
  update(change: (current: T) => T): void
  readonly readonly: ReadonlyStore<T>
}

let depth = 0
const queue = new Set<() => void>()

function schedule(job: () => void): void {
  if (depth > 0) queue.add(job)
  else run(job)
}

function run(job: () => void): void {
  try {
    job()
  } catch (e) {
    queueMicrotask(() => {
      throw e
    })
  }
}

export function batch<T>(write: () => T): T {
  depth++
  try {
    return write()
  } finally {
    depth--
    if (depth === 0) flush()
  }
}

function flush(): void {
  depth++
  try {
    while (queue.size > 0) {
      const jobs = [...queue]
      queue.clear()
      for (const job of jobs) run(job)
    }
  } finally {
    depth--
  }
}

function listenerSet() {
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of [...listeners]) run(listener)
  }
  return { listeners, notify }
}

export function memoryStore<T>(initial: T): Store<T> {
  let value = initial
  const { listeners, notify } = listenerSet()
  const readonly: ReadonlyStore<T> = {
    get: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const set = (next: T) => {
    if (Object.is(next, value)) return
    value = next
    schedule(notify)
  }
  return { ...readonly, set, update: (change) => set(change(value)), readonly }
}

type Values<S extends readonly ReadonlyStore<unknown>[]> = {
  [K in keyof S]: S[K] extends ReadonlyStore<infer V> ? V : never
}

export function derived<const S extends readonly ReadonlyStore<unknown>[], T>(
  sources: S,
  compute: (...values: Values<S>) => T,
  equals: (a: T, b: T) => boolean = Object.is,
): ReadonlyStore<T> {
  let inputs: unknown[] | undefined
  let value!: T
  let notified: T | undefined
  const { listeners, notify } = listenerSet()
  let detach: (() => void)[] = []

  const get = (): T => {
    const next = sources.map((source) => source.get())
    if (inputs && next.every((input, i) => Object.is(input, inputs![i]))) return value
    const computed = compute(...(next as Values<S>))
    if (!inputs || !equals(value, computed)) value = computed
    inputs = next
    return value
  }
  const check = () => {
    const next = get()
    if (next === notified) return
    notified = next
    notify()
  }
  const onSource = () => schedule(check)

  return {
    get,
    subscribe(listener) {
      const first = listeners.size === 0
      listeners.add(listener)
      if (first) {
        notified = get()
        detach = sources.map((source) => source.subscribe(onSource))
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return
        for (const off of detach) off()
        detach = []
      }
    },
  }
}

export function until<T, R>(
  store: ReadonlyStore<T>,
  pick: (value: T) => R | undefined,
  signal?: AbortSignal,
): Promise<R | undefined> {
  return new Promise((resolve) => {
    let off = () => {}
    const end = (value: R | undefined) => {
      off()
      signal?.removeEventListener("abort", aborted)
      resolve(value)
    }
    const aborted = () => end(undefined)
    const check = () => {
      const picked = pick(store.get())
      if (picked !== undefined) end(picked)
    }
    if (signal?.aborted) return resolve(undefined)
    signal?.addEventListener("abort", aborted)
    off = store.subscribe(check)
    check()
  })
}
