/**
 * The one timer platform/ keeps: a wait of `ms` for something the wallet cannot wait on, such as
 * another page releasing kv-store's OPFS pool, whose Web Lock name kv-store keeps private. Each
 * caller says beside its call what it waits for and why it can't wait on it. Every other wait reads
 * the Page clock or runs under the Runtime's `within`, so web-wallet's eslint config exempts this
 * file alone from local/timer-in-view. True once `ms` has passed, false if `signal` aborts first.
 */
export function noEventWait(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (signal?.aborted) return resolve(false)
    const aborted = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", aborted)
      resolve(true)
    }, ms)
    signal?.addEventListener("abort", aborted, { once: true })
  })
}
