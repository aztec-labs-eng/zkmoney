import { useMemo, useSyncExternalStore } from "react"
import type { RequestStorage, PaymentRequest } from "../core/storages/RequestStorage"
import { asyncRecordSource, type AsyncRecordSnapshot } from "./asyncRecordSource"

const sources = new WeakMap<RequestStorage, ReturnType<typeof asyncRecordSource<PaymentRequest>>>()
const unread: AsyncRecordSnapshot<PaymentRequest> = { records: null, unavailable: false }
const noSubscription = () => () => {}
const getUnread = () => unread

/** Live requests shared by active consumers; releases records and retries after the last unmount. */
export function usePaymentRequestRecords(
  store: RequestStorage | undefined,
): AsyncRecordSnapshot<PaymentRequest> {
  const source = useMemo(() => {
    if (!store) return undefined
    let source = sources.get(store)
    if (!source) {
      source = asyncRecordSource(
        () => store.list(),
        (refresh) => store.subscribe(refresh),
      )
      sources.set(store, source)
    }
    return source
  }, [store])
  return useSyncExternalStore(source?.subscribe ?? noSubscription, source?.getSnapshot ?? getUnread)
}
