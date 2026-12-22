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
