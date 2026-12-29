import { useMemo } from "react"
import { useStore } from "@obsidion/front-core/react"
import { selectReceivedRequestCount } from "@obsidion/wallet-features/flows/requests/receivedRequestCount"
import { useContactDirectory } from "../../session/contacts"
import { useSession } from "../../session/session"

/** The count on the navigation's Requests entry. */
export function useReceivedRequestCount(): number {
  const { requests: store, page } = useSession()
  const { contacts, hydrated, failed } = useContactDirectory()
  const requests = useStore(store.view)
  const now = useStore(page.wallClock)
  return useMemo(
    () =>
      selectReceivedRequestCount(requests, {
        contacts,
        contactsCurrent: hydrated && !failed,
        now,
      }),
    [requests, contacts, hydrated, failed, now],
  )
}
