
import type { PendingTxRecord } from "./types.js"

export type PendingTxStoreListener = (txHash: string) => void

export type PendingTxListListener = (records: readonly PendingTxRecord[]) => void

export interface IPendingTxStore {
  load(): Promise<void>

  create(record: PendingTxRecord): Promise<void>

  get(txHash: string): Promise<PendingTxRecord | undefined>

  list(): Promise<readonly PendingTxRecord[]>

  listExpired(): Promise<readonly PendingTxRecord[]>

  patch(
    txHash: string,
    fields: Partial<Omit<PendingTxRecord, "txHash">>,
  ): Promise<boolean>

  remove(txHash: string): Promise<void>

  removeExpired(txHash: string): Promise<void>

  clearAll(): Promise<void>

  onUpdated(listener: PendingTxStoreListener): () => void

  onListChanged(listener: PendingTxListListener): () => void
}
