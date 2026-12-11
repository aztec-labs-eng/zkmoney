/** How long the page waits for a worker's own worker to load before it gives bb.js one thread. */
export const THREADS_PROBE_MS = 5_000

/**
 * Whether bb.js can prove on several threads here: the page shares memory, and a worker that a
 * worker starts loads and shares that memory, as bb.js's thread workers do. Android's web view asks
 * the app's service worker client for that worker's script, so where the app serves none the
 * worker never loads, and bb.js would wait for its threads for ever. Resolves false then, after
 * `timeoutMs` at most, and never rejects.
 */
export async function threadsLoad(timeoutMs = THREADS_PROBE_MS): Promise<boolean> {
  if (globalThis.crossOriginIsolated !== true || typeof SharedArrayBuffer === "undefined")
    return false
  let worker: Worker | undefined
  try {
    worker = new Worker(new URL("./threadsProbe.worker.ts", import.meta.url), { type: "module" })
    const probe = worker
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      const end = (loaded: boolean) => {
        clearTimeout(timer)
        resolve(loaded)
      }
      probe.onmessage = (event: MessageEvent<unknown>) => end(event.data === true)
      probe.onerror = () => end(false)
    })
  } catch {
    return false
  } finally {
    worker?.terminate()
  }
}

/**
 * bb.js's start options in this page: one thread unless `threadsLoad` found that its threads load.
 * Without `threads`, bb.js starts as many threads as the phone has cores wherever memory is shared.
 */
export const barretenbergThreads = (loaded: boolean): { threads?: number } =>
  loaded ? {} : { threads: 1 }
