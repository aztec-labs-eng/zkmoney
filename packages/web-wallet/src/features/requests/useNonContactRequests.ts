import { useEffect, useMemo, useState } from "react"
import {
  RequestStorage,
  contactTagSet,
  nonContactInbox,
  useConfigValue,
  useContactsDirectory,
  type PaymentRequest,
} from "@obsidion/front-core"

/** Pending requests from people outside the contact book. Empty while the Settings toggle is off. */
export function useNonContactRequests(): {
  requests: PaymentRequest[]
  allowed: boolean
  setAllowed: (allowed: boolean) => Promise<void>
} {
  const { value: allowed, setValue: setAllowed } = useConfigValue("allowNonContactRequests")
  const { contacts, hydrated } = useContactsDirectory()
  const [all, setAll] = useState<PaymentRequest[]>([])
  useEffect(() => {
    const store = RequestStorage.get()
    const load = () => {
      store.list().then(setAll, () => setAll([]))
    }
    load()
    return store.subscribe(load)
  }, [])
  const requests = useMemo(
    // Before contacts load, every requester would read as a non-contact.
    () => (allowed && hydrated ? nonContactInbox(all, contactTagSet(contacts), Date.now()) : []),
    [allowed, hydrated, all, contacts],
  )
  return { requests, allowed, setAllowed }
}
