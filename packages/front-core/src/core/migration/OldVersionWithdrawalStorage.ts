import type { IStorageAdapter } from "../storages/adapter"
import { RecordStorage } from "./RecordStorage"

const KEY_OLD_VERSION_WITHDRAWALS = "@obsidion/migration/old-version-withdrawals"

export interface OldVersionRefund {
  portal: string
  ids: string[]
  deposits?: { leafIndex: string; amount: string }[]
  usd: string
  l2TxHash: string
  sentAt?: number
  l1TxHash?: string
  dropped?: boolean
}

export interface OldVersionWithdrawal {
  id: string
  startTime: number
  to: string
  feeUsd: string
  fromBlock: string
  refunds: OldVersionRefund[]
  allSent?: boolean
  phase: "sending" | "done" | "failed"
}

// eslint-disable-next-line local/legacy-store -- ZKM-1625
export class OldVersionWithdrawalStorage extends RecordStorage<OldVersionWithdrawal> {
  // eslint-disable-next-line local/legacy-store -- ZKM-1625
  constructor(storage: IStorageAdapter) {
    super({
      storage,
      storageKey: KEY_OLD_VERSION_WITHDRAWALS,
      keyOf: (record) => record.id,
      sortBy: (record) => record.startTime,
      label: "OldVersionWithdrawalStorage",
      strict: true,
      retryLoadOnReadError: true,
    })
  }

  get(id: string): OldVersionWithdrawal | null {
    return this.getByKey(id)
  }

  put(record: OldVersionWithdrawal): Promise<OldVersionWithdrawal> {
    return this.setRecord(record.id, record)
  }

  update(
    id: string,
    change: (record: OldVersionWithdrawal) => OldVersionWithdrawal,
  ): Promise<OldVersionWithdrawal | null> {
    return this.updateRecord(id, (current) => current && change(current))
  }
}
