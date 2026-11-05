import { allAtOnce, type Spread } from "@obsidion/front-core"
import { groupsIsolated } from "../config/isolation"

/**
 * A poll's per-group reads, spread over `windowMs` in the Desktop build, so the RPC sees no burst
 * that names several groups: the window is cut into one slot per item, the items are shuffled into
 * them, and each starts at a random time in its slot, at least `MIN_GAP_MS` after the one before.
 * Other builds, and a single group, start at once.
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

let nextStart = 0

/**
 * Waits for this caller's start: at least `MIN_GAP_MS` after the previous caller's start, plus up to
 * 800 ms more at random.
 */
export function staggerStart(signal?: AbortSignal): Promise<void> {
  const now = Date.now()
  const start = Math.max(now, nextStart) + Math.random() * 800
  nextStart = start + MIN_GAP_MS
  return delay(start - now, signal)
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
