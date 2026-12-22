import { useMemo } from "react"
import {
  nonContactInbox,
  type ContactDirectory,
  type Page,
  type PaymentRequest,
  type ReadonlyStore,
  type Requests,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

export function useNonContactRequests(
  session: {
    requests: Requests
    device: ReadonlyStore<{ allowNonContactRequests: boolean }>
    page: Pick<Page, "wallClock">
  },
  { contacts, hydrated, failed }: ContactDirectory,
): {
  requests: PaymentRequest[]
  unavailable: boolean
  allowed: boolean
} {
  const { requests: store, device } = session
  const allowed = useStore(device, (s) => s.allowNonContactRequests)
  const all = useStore(store.view)
  const loaded = useStore(store.loaded)
  const { wallClock } = session.page
  const now = useStore(wallClock)
  const current = hydrated && !failed && loaded
  const requests = useMemo(
    () => (allowed && current ? nonContactInbox(all, contacts, now) : []),
    [allowed, current, all, contacts, now],
  )
  return {
    requests,
    unavailable: allowed && failed,
    allowed,
  }
}
