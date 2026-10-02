import { useEffect, useMemo, useState } from "react"
import {
  RequestStorage,
  TransactionStorage,
  approvedContactTags,
  globalEventEmitter,
  nonContactInbox,
  useConfigValue,
  useContactsDirectory,
  type PaymentRequest,
  type Transaction,
} from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

/** Pending requests from people outside the contact book. Empty while the Settings toggle is off. */
export function useNonContactRequests(): {
  requests: PaymentRequest[]
  allowed: boolean
  setAllowed: (allowed: boolean) => Promise<void>
} {
  const { value: allowed, setValue: setAllowed } = useConfigValue("allowNonContactRequests")
  const { contacts, hydrated: contactsHydrated } = useContactsDirectory()
  const [all, setAll] = useState<PaymentRequest[]>([])
  const [transactions, setTransactions] = useState<Transaction[] | null>(null)
  useEffect(() => {
    const store = RequestStorage.get()
    const load = () => {
      store.list().then(setAll, () => setAll([]))
    }
    load()
    return store.subscribe(load)
  }, [])
  useEffect(() => {
    const load = () => {
      TransactionStorage.get(webStorage)
        .getTransactions()
        .then(setTransactions, () => setTransactions([]))
    }
    load()
    globalEventEmitter.onTransactionsUpdated(load)
    return () => globalEventEmitter.offTransactionsUpdated(load)
  }, [])
  const requests = useMemo(
    // Before contacts load every requester reads as a non-contact, and before transactions load an
    // answered request reads as unanswered.
    () =>
      allowed && contactsHydrated && transactions
        ? nonContactInbox(all, transactions, approvedContactTags(contacts), Date.now())
        : [],
    [allowed, contactsHydrated, all, transactions, contacts],
  )
  return { requests, allowed, setAllowed }
}
