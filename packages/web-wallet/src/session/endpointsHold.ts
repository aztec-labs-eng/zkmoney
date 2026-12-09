/**
 * Pre-sign-in work a reload would cut short: a sign-in, or a signup's "Unlock access". Saving
 * endpoints reloads the page, so the invitation frame's endpoints pill stays disabled while any
 * screen holds. The page holds the count, so one holder's release never frees another's.
 */
import type { ReadonlyStore, Store } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"

export function useEndpointsHeld(holds: ReadonlyStore<number>): boolean {
  return useStore(holds, (count) => count > 0)
}

/** One hold per showing: it adds one when the holder shows and takes it back when it goes. */
export function openEndpointsHold(latest: () => { holds: Store<number> }) {
  return {
    start(signal: AbortSignal) {
      const { holds } = latest()
      holds.update((count) => count + 1)
      signal.addEventListener("abort", () => holds.update((count) => count - 1), { once: true })
    },
  }
}
