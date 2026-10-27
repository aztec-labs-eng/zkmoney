import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"
import type { SwapMove } from "./swapMoves"

export const KEY_SWAP_MOVES = "@obsidion/swaps/moves"

/** The swaps this front made, keyed by their burn's withdrawal record. Strict: a swap must be durable before it is acted on. */
export class SwapMoveStorage extends RecordStorage<SwapMove> {
  constructor(storage: IStorageAdapter) {
    super({
      storage,
      storageKey: KEY_SWAP_MOVES,
      keyOf: (record) => record.withdrawalLocalId,
      sortBy: (record) => record.startTime,
      label: "SwapMoveStorage",
      strict: true,
    })
  }

  get(withdrawalLocalId: string): SwapMove | null {
    return this.getByKey(withdrawalLocalId)
  }

  put(record: SwapMove): Promise<SwapMove> {
    return this.setRecord(record.withdrawalLocalId, record)
  }

  /** Drops a swap whose burn never went out. */
  remove(withdrawalLocalId: string): Promise<void> {
    return this.removeByKey(withdrawalLocalId)
  }
}
