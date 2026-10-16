import { useEffect, useMemo, useState } from "react"
import {
  TransactionStorage,
  approvedContactTags,
  globalEventEmitter,
  isFromNonContact,
  withoutAnsweredRequests,
  useConfigValue,
  useContactsDirectory,
  type PaymentRequest,
  type Transaction,
} from "@obsidion/front-core"
import { useRequestRecords } from "./useRequestRecords"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

const RETRY_MS = 5_000

/** Pending incoming requests, grouped by whether the requester is an approved contact. */
export function useIncomingRequests(): {
  requests: PaymentRequest[]
  contactRequests: PaymentRequest[]
  otherRequests: PaymentRequest[]
  hydrated: boolean
  /** A request, contact, or transaction read failed; the hooks retry before listing requests. */
  unavailable: boolean
  allowed: boolean
  setAllowed: (allowed: boolean) => Promise<void>
} {
  const { value: allowed, setValue: setAllowed } = useConfigValue("allowNonContactRequests")
  const { contacts, hydrated: contactsHydrated, failed: contactsFailed } = useContactsDirectory()
  const { records: all, unavailable: requestsFailed, clock } = useRequestRecords()
  /** The last good read. A failed read keeps it, so its sends still hide the requests they answered. */
  const [transactions, setTransactions] = useState<Transaction[] | null>(null)
  const [transactionsFailed, setTransactionsFailed] = useState(false)

  useEffect(() => {
    let active = true
    let reads = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      clearTimeout(retry)
      const read = ++reads
      const current = () => active && read === reads
      TransactionStorage.get(webStorage)
        .getTransactions()
        .then(
          (rows) => {
            if (!current()) return
            setTransactions(rows)
            setTransactionsFailed(false)
          },
          (error) => {
            if (!current()) return
            console.warn(error)
            setTransactionsFailed(true)
            retry = setTimeout(load, RETRY_MS)
          },
        )
    }
    load()
    globalEventEmitter.onTransactionsUpdated(load)
    return () => {
      active = false
      clearTimeout(retry)
      globalEventEmitter.offTransactionsUpdated(load)
    }
  }, [])

  // Without a current read of the contacts a requester can be classified wrongly.
  const contactsCurrent = contactsHydrated && !contactsFailed
  const unavailable = requestsFailed || transactionsFailed || contactsFailed
  const hydrated = contactsHydrated && all !== null && transactions !== null
  const groups = useMemo(() => {
    if (!contactsCurrent || !all || !transactions || unavailable)
      return { contactRequests: [], otherRequests: [] }
    const tags = approvedContactTags(contacts)
    const now = Date.now()
    const pending = withoutAnsweredRequests(all, transactions)
      .filter(
        (r) =>
          r.direction === "incoming" &&
          r.status === "pending" &&
          (r.expiresAt == null || r.expiresAt >= now),
      )
      .sort((a, b) => b.createdAt - a.createdAt)
    return {
      contactRequests: pending.filter((r) => !isFromNonContact(r, tags)),
      otherRequests: allowed ? pending.filter((r) => isFromNonContact(r, tags)) : [],
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, contactsCurrent, all, transactions, unavailable, contacts, clock])
  return {
    ...groups,
    requests: [...groups.contactRequests, ...groups.otherRequests],
    hydrated,
    unavailable,
    allowed,
    setAllowed,
  }
}
