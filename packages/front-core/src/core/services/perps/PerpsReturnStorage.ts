import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"
import type { PerpsReturnRecord } from "./perpsReturn"

export const KEY_PERPS_RETURNS = "@obsidion/perps/returns"

/** The returns this front sent from its Hyperliquid account. The deposit store tracks each one's arrival. */
export class PerpsReturnStorage extends RecordStorage<PerpsReturnRecord> {
  constructor(storage: IStorageAdapter) {
    super({
      storage,
      storageKey: KEY_PERPS_RETURNS,
      keyOf: (record) => `${record.account.toLowerCase()}:${record.id}`,
      sortBy: (record) => record.startTime,
      label: "PerpsReturnStorage",
      strict: true,
    })
  }

  put(record: PerpsReturnRecord): Promise<PerpsReturnRecord> {
    return this.setRecord(`${record.account.toLowerCase()}:${record.id}`, record)
  }
}
