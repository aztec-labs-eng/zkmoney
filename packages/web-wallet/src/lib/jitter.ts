import { allAtOnce, type Spread } from "@obsidion/front-core"
import { groupsIsolated } from "../config/isolation"

/**
 * A poll's per-group reads, started at random times over `windowMs` in the Desktop build, so the
 * RPC sees no burst that names several groups. Other builds, and a single group, start at once.
 */
export function spreadOver(windowMs: number, random: () => number = Math.random): Spread {
  if (!groupsIsolated()) return allAtOnce
  return async (items, run, signal) => {
    if (items.length < 2) return allAtOnce(items, run)
    await Promise.all(
      items.map(async (item) => {
        await delay(random() * windowMs, signal)
        return run(item)
      }),
    )
  }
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
