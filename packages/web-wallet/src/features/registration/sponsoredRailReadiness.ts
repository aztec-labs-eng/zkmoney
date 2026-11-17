/**
 * Whether the sponsored rail can carry a subscribe for this account yet, from front-core's
 * `sponsoredRail` query. The route gate uses it to hold flows that would only be refused on chain,
 * and the upgrade to tell an account still being set up on this version.
 */
import { railPendingOf, railWaits, useStore } from "@obsidion/front-core"
import { useSession } from "../../session/session"

/** {@link railWaits}, kept current. */
export function useSponsoredRailPending(): boolean | undefined {
  return useStore(useSession().railPending, railWaits)
}

/** The last read failed: pending above means unknown, not a registration on its way. */
export function useSponsoredRailReadFailed(): boolean {
  return useStore(useSession().railPending, (s) => {
    const waiting = railPendingOf(s)
    return !!waiting && waiting.pending === "read-error"
  })
}
