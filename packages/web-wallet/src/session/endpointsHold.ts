import type { ReadonlyStore, Store } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"

export function useEndpointsHeld(holds: ReadonlyStore<number>): boolean {
  return useStore(holds, (count) => count > 0)
}

export function openEndpointsHold(latest: () => { holds: Store<number> }) {
  return {
    start(signal: AbortSignal) {
      const { holds } = latest()
      holds.update((count) => count + 1)
      signal.addEventListener("abort", () => holds.update((count) => count - 1), { once: true })
    },
  }
}
