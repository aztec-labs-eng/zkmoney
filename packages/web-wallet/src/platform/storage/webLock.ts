/**
 * Web Locks, which every browser the passkey policy admits has (`passkeysSupported` requires them);
 * a same-realm queue per name stands in where there is no `navigator.locks` at all, which is the
 * node test environment.
 */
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
