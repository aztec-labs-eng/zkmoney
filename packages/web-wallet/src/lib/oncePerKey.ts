/** `run` once per `key` for the page's lifetime; a failed run is forgotten, so a later call tries again. */
export function oncePerKey<T>(
  runs: Map<string, Promise<T>>,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  let pending = runs.get(key)
  if (!pending) {
    pending = run()
    runs.set(key, pending)
    pending.catch(() => {
      if (runs.get(key) === pending) runs.delete(key)
    })
  }
  return pending
}
