/** The sponsored rail's readiness as the session's `sponsoredRail` query answers it, for views. */
import { railPendingOf, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/**
 * Whether the account still waits to ride the sponsored rail, from the `sponsoredRail` task.
 * A `false` means the account can ride the rail, not that any given batch is paid for.
 */
export function useSponsoredRailPending({
  railPending,
}: Pick<Session, "railPending">): boolean | undefined {
  return useStore(railPending, (s) => {
    const waiting = railPendingOf(s)
    return waiting === undefined ? undefined : waiting !== false
  })
}

/** The last read failed: pending above means unknown, not a registration on its way. */
export function useSponsoredRailReadFailed({ railPending }: Pick<Session, "railPending">): boolean {
  return useStore(railPending, (s) => {
    const waiting = railPendingOf(s)
    return !!waiting && waiting.pending === "read-error"
  })
}
