/** Web Locks where the browser has them; a same-tab queue per name where it does not (tests, old engines). */
const queues = new Map<string, Promise<unknown>>()

export async function withWebLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManager }) | undefined)?.locks
  if (locks?.request) return locks.request(name, fn) as Promise<T>
  const previous = queues.get(name) ?? Promise.resolve()
  const run = previous.then(fn, fn)
  queues.set(
    name,
    run.catch(() => {}),
  )
  return run
}
