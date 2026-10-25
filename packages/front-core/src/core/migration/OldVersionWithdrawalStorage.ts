import type { IStorageAdapter } from "../storages/adapter"
import { RecordStorage } from "../services/bridge/RecordStorage"

const KEY_OLD_VERSION_WITHDRAWALS = "@obsidion/migration/old-version-withdrawals"

/** One refund of a withdrawal, sent in a sponsored broadcast. */
export interface OldVersionRefund {
  /** The frozen portal that runs it on L1. */
  portal: string
  /** Its refund nullifiers: the portal's `WithdrawalOrRefund` log names one of them. */
  ids: string[]
  /** What it sends, net of the relayer's tip, in 18-decimal USD. */
  usd: string
  l2TxHash: string
  /** Set once the portal ran it. */
  l1TxHash?: string
}

/**
 * Old-version funds sent to an L1 address from zk.money. It is `sending` until the portal ran every
 * refund, then `done`.
 */
export interface OldVersionWithdrawal {
  id: string
  startTime: number
  to: string
  /** What the relayers took, in 18-decimal USD. */
  feeUsd: string
  /** The L1 block the run began at: no refund ran before it. */
  fromBlock: string
  refunds: OldVersionRefund[]
  phase: "sending" | "done"
}

/** The withdrawals this front made from old versions. Strict: a sent refund must be durable. */
export class OldVersionWithdrawalStorage extends RecordStorage<OldVersionWithdrawal> {
  constructor(storage: IStorageAdapter) {
    super({
      storage,
      storageKey: KEY_OLD_VERSION_WITHDRAWALS,
      keyOf: (record) => record.id,
      sortBy: (record) => record.startTime,
      label: "OldVersionWithdrawalStorage",
      strict: true,
    })
  }

  get(id: string): OldVersionWithdrawal | null {
    return this.getByKey(id)
  }

  put(record: OldVersionWithdrawal): Promise<OldVersionWithdrawal> {
    return this.setRecord(record.id, record)
  }
}
