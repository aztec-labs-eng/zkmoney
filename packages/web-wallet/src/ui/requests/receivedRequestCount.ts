import { useMemo } from "react"
import { useStore } from "@obsidion/front-core/react"
import { selectReceivedRequestCount } from "@obsidion/wallet-features/flows/requests/receivedRequestCount"
import { useContactDirectory } from "../../session/contacts"
import { useSession } from "../../session/session"

/** The count on the navigation's Requests entry. */
export function useReceivedRequestCount(): number {
  const { requests: store, device, page } = useSession()
  const allowed = useStore(device, (s) => s.allowNonContactRequests)
  const { contacts, hydrated, failed } = useContactDirectory()
  const requests = useStore(store.view)
  const loaded = useStore(store.loaded)
  const now = useStore(page.wallClock)
  return useMemo(
    () =>
      selectReceivedRequestCount(requests, {
        contacts,
        contactsCurrent: hydrated && !failed,
        nonContactsListed: allowed && loaded,
        now,
      }),
    [requests, contacts, hydrated, failed, allowed, loaded, now],
  )
}
