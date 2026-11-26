/**
 * Pre-sign-in work a reload would cut short: a sign-in, or a signup's "Unlock access". Saving
 * endpoints reloads the page, so the invitation frame's endpoints pill stays disabled while any
 * screen holds. The page holds the count, so one holder's release never frees another's.
 */
import { useLayoutEffect } from "react"
import type { ReadonlyStore, Store } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"

export function useEndpointsHeld(holds: ReadonlyStore<number>): boolean {
  return useStore(holds, (count) => count > 0)
}

/**
 * Holds while `active`; releases when it turns false or the caller unmounts. A layout effect, so
 * the pill is disabled in the same paint as the work that starts.
 */
export function useHoldEndpoints(holds: Store<number>, active: boolean): void {
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useLayoutEffect(() => {
    if (!active) return
    holds.update((count) => count + 1)
    return () => holds.update((count) => count - 1)
  }, [holds, active])
}
