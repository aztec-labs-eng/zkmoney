import { useMemo } from "react"
import {
  TransactionStorage,
  approvedContactTags,
  isFromNonContact,
  withoutAnsweredRequests,
  useConfigValue,
  useContactsDirectory,
  useTransactionRecords,
  type PaymentRequest,
} from "@obsidion/front-core"
import { useRequestRecords } from "./useRequestRecords"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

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
  lookupContact: ReturnType<typeof useContactsDirectory>["lookup"]
} {
  const { value: allowed, setValue: setAllowed } = useConfigValue("allowNonContactRequests")
  const {
    contacts,
    hydrated: contactsHydrated,
    failed: contactsFailed,
    lookup: lookupContact,
  } = useContactsDirectory()
  const { records: all, unavailable: requestsFailed, clock } = useRequestRecords()
  const { records: transactions, unavailable: transactionsFailed } = useTransactionRecords(
    useMemo(() => TransactionStorage.get(webStorage), []),
  )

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
    lookupContact,
  }
}
