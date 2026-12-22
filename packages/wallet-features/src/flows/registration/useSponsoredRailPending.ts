import { railPendingOf, type RailQuery } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

export function useSponsoredRailPending({
  railPending,
}: {
  railPending: RailQuery
}): boolean | undefined {
  return useStore(railPending, (s) => {
    const waiting = railPendingOf(s)
    return waiting === undefined ? undefined : waiting !== false
  })
}

export function useSponsoredRailReadFailed({ railPending }: { railPending: RailQuery }): boolean {
  return useStore(railPending, (s) => {
    const waiting = railPendingOf(s)
    return !!waiting && waiting.pending === "read-error"
  })
}
