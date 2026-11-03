import type { Database } from "../../../engine/database"
import { persistentStore, type PersistentStore } from "../../../engine/persistentStore"
import { cashOutTransition, type CashOutEvent, type CashOutRecord } from "./cashOutRecord"

/** The account's cash-outs, each changed only through {@link cashOutTransition}. */
export interface CashOuts {
  readonly ready: Promise<void>
  readonly view: PersistentStore<CashOutRecord>["view"]
  create(record: CashOutRecord): Promise<void>
  apply(id: string, event: CashOutEvent): Promise<CashOutRecord | undefined>
  /** The lowest derivation index no record holds. */
  nextIndex(): number
}

export function createCashOuts({ db }: { db: Database }): CashOuts {
  const store = persistentStore<CashOutRecord>(db, {
    prefix: "peerCashOuts",
    version: 1,
    id: (record) => record.id,
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    create: (record) => store.put(record),
    apply: (id, event) =>
      store.apply(id, (current) =>
        current ? cashOutTransition(current, event, Date.now()) : undefined,
      ),
    nextIndex() {
      const used = new Set(store.view.get().records.map((record) => record.index))
      let index = 0
      while (used.has(index)) index++
      return index
    },
  }
}
