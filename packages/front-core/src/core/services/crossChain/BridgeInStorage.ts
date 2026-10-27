import type { IStorageAdapter } from "../../storages/adapter"
import { RecordStorage } from "../bridge/RecordStorage"
import { BRIDGE_IN_TERMINAL, type BridgeInProvider, type BridgeInRecord } from "./types"
import type { Hex } from "viem"

export const KEY_BRIDGE_INS = "@obsidion/crossChain/bridgeIns"

/** Bridge-ins this front sent, keyed by origin transaction. Strict: a sent bridge must be durable before it is tracked. */
export class BridgeInStorage extends RecordStorage<BridgeInRecord> {
  constructor(storage: IStorageAdapter) {
    super({
      storage,
      storageKey: KEY_BRIDGE_INS,
      keyOf: (record) => record.originTxHash.toLowerCase(),
      sortBy: (record) => record.startTime,
      label: "BridgeInStorage",
      strict: true,
    })
  }

  get(originTxHash: Hex): BridgeInRecord | null {
    return this.getByKey(originTxHash.toLowerCase())
  }

  put(record: BridgeInRecord): Promise<BridgeInRecord> {
    return this.setRecord(record.originTxHash.toLowerCase(), record)
  }
}

export const isBridgeInPending = (record: BridgeInRecord) => !BRIDGE_IN_TERMINAL.includes(record.status)

/** Asks the provider about every pending bridge-in once; a failed read leaves that record as it was. */
export async function settleBridgeIns(
  store: BridgeInStorage,
  provider: BridgeInProvider,
  now: () => number = Date.now,
): Promise<BridgeInRecord[]> {
  await store.load()
  const changed: BridgeInRecord[] = []
  for (const record of store.list().filter(isBridgeInPending)) {
    const next = await provider.status(record.originChainId, record.originTxHash).catch(() => undefined)
    if (!next || next.status === record.status) continue
    changed.push(
      await store.put({
        ...record,
        ...next,
        ...(BRIDGE_IN_TERMINAL.includes(next.status) ? { endTime: now() } : {}),
      }),
    )
  }
  return changed
}
