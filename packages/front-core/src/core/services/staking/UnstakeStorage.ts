import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"
import type { UnstakeRecord } from "./unstakeTypes"

const KEY_UNSTAKES = "@obsidion/staking/unstakes"

/** The unstakes this front started or rescanned. Strict: an unstake must be durable before its transaction goes out. */
export class UnstakeStorage extends RecordStorage<UnstakeRecord> {
  constructor(storage: IStorageAdapter) {
    super({
      storage,
      storageKey: KEY_UNSTAKES,
      keyOf: (record) => record.id,
      sortBy: (record) => record.startTime,
      label: "UnstakeStorage",
      strict: true,
    })
  }

  get(id: string): UnstakeRecord | null {
    return this.getByKey(id)
  }

  put(record: UnstakeRecord): Promise<UnstakeRecord> {
    return this.setRecord(record.id, record)
  }

  remove(id: string): Promise<void> {
    return this.removeByKey(id)
  }
}
