import { allAtOnce, type Spread } from "@obsidion/front-core"
import { startSlots } from "@obsidion/core/cadence"

/**
 * Spreads a poll's per-group reads over `windowMs`, in random order and at random times apart
 * (`startSlots`), so the RPC never sees one burst that names several groups. A single item starts
 * at once.
 */
export function spreadOver(windowMs: number, now = Date.now, random = Math.random): Spread {
  const nextStart = startSlots({ windowMs, now, random })
  return async (items, run, signal) => {
    if (items.length < 2) return allAtOnce(items, run)
    await Promise.all(
      items.map(async (item) => {
        await delay(nextStart(), signal)
        return run(item)
      }),
    )
  }
}

/** A wait that spaces out the starts of its callers (`startSlots`) within a second. */
export function staggered(
  now = Date.now,
  random = Math.random,
): (signal?: AbortSignal) => Promise<void> {
  const nextStart = startSlots({ windowMs: 1_000, now, random })
  return (signal) => delay(nextStart(), signal)
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", aborted)
      resolve()
    }, ms)
    const aborted = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    signal?.addEventListener("abort", aborted, { once: true })
  })
}
