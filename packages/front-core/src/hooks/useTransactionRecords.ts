import { useMemo, useSyncExternalStore } from "react"
import type { TransactionStorage } from "../core/storages/TransactionStorage"
import { globalEventEmitter } from "../core/services/GlobalEventEmitter"
import type { Transaction } from "../types/transactions"
import { asyncRecordSource, type AsyncRecordSnapshot } from "./asyncRecordSource"

const sources = new WeakMap<TransactionStorage, ReturnType<typeof asyncRecordSource<Transaction>>>()
const unread: AsyncRecordSnapshot<Transaction> = { records: null, unavailable: false }
const noSubscription = () => () => {}
const getUnread = () => unread

/** Event-driven transaction history shared by active consumers, with failed reads retried. */
export function useTransactionRecords(
  store: TransactionStorage | undefined,
): AsyncRecordSnapshot<Transaction> {
  const source = useMemo(() => {
    if (!store) return undefined
    let source = sources.get(store)
    if (!source) {
      source = asyncRecordSource(
        () => store.getTransactions(),
        (refresh) => {
          globalEventEmitter.onTransactionsUpdated(refresh)
          return () => globalEventEmitter.offTransactionsUpdated(refresh)
        },
      )
      sources.set(store, source)
    }
    return source
  }, [store])
  return useSyncExternalStore(source?.subscribe ?? noSubscription, source?.getSnapshot ?? getUnread)
}
