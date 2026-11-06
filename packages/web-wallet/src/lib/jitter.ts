import { allAtOnce, type Spread } from "@obsidion/front-core"
import { groupsIsolated } from "../config/isolation"

/**
 * Spreads a poll's per-group reads over `windowMs` when groups are isolated, in random order and at
 * random times at least `MIN_GAP_MS` apart, so the RPC never sees one burst that names several
 * groups. Otherwise, and for a single item, everything starts at once.
 */
export function spreadOver(windowMs: number, random: () => number = Math.random): Spread {
  if (!groupsIsolated()) return allAtOnce
  return async (items, run, signal) => {
    if (items.length < 2) return allAtOnce(items, run)
    const slot = Math.max(windowMs / items.length, MIN_GAP_MS)
    await Promise.all(
      shuffled(items, random).map(async (item, i) => {
        await delay(i * slot + random() * (slot - MIN_GAP_MS), signal)
        return run(item)
      }),
    )
  }
}

const MIN_GAP_MS = 200

/**
 * A wait that spaces out the starts of its callers: each starts at least `MIN_GAP_MS` after the
 * previous caller's start, plus up to 800 ms more at random.
 */
export function staggered(): (signal?: AbortSignal) => Promise<void> {
  let nextStart = 0
  return (signal) => {
    const now = Date.now()
    const start = Math.max(now, nextStart) + Math.random() * 800
    nextStart = start + MIN_GAP_MS
    return delay(start - now, signal)
  }
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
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
