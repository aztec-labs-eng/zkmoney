/** The sponsored rail's readiness as the session's `sponsoredRail` query answers it, for views. */
import { railCapacityOf, railPendingOf, type RailQuery } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/**
 * Whether the account still waits to ride the sponsored rail, from the `sponsoredRail` task.
 * A `false` means the account can ride the rail, not that any given batch is paid for.
 */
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

/** The last read failed: pending above means unknown, not a registration on its way. */
export function useSponsoredRailReadFailed({ railPending }: { railPending: RailQuery }): boolean {
  return useStore(railPending, (s) => {
    const waiting = railPendingOf(s)
    return !!waiting && waiting.pending === "read-error"
  })
}

/**
 * How many messages one sponsored withdrawal carries. Undefined while the account waits to ride the
 * rail, and while its last read failed.
 */
export function useWithdrawalCapacity({
  railPending,
}: {
  railPending: RailQuery
}): number | undefined {
  return useStore(railPending, railCapacityOf)
}
