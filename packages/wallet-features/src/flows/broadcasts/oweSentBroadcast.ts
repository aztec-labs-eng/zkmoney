import {
  broadcastJob,
  dropBroadcast,
  landBroadcast,
  loadRecords,
  type BroadcastWrites,
  type Database,
  type OwedBroadcast,
  type Operations,
  type SipaDeposits,
} from "@obsidion/front-core/headless"
import { broadcastOperation } from "./broadcastOperation"

export interface OweSentStores {
  db: Pick<Database, "write">
  sipaDeposits: Pick<SipaDeposits, "ready" | "apply">
  operations: Pick<Operations, "view" | "begin" | "apply" | "release">
  page: { now(): number }
}

export async function oweSentBroadcast(
  session: OweSentStores,
  address: string,
  owed: Omit<OwedBroadcast, "operationId">,
  txHash: string,
): Promise<void> {
  const { db, sipaDeposits, operations } = session
  const at = session.page.now()
  const operationId = `broadcast_${address.toLowerCase()}_${at}`
  await sipaDeposits.ready
  await loadRecords(operations.view)
  try {
    await db.write(async (w) => {
      const event = { type: "broadcastOwed", address, owed: { ...owed, operationId }, at } as const
      const record = await sipaDeposits.apply(address, event, w)
      if (record?.broadcast?.operationId !== operationId) return
      await operations.begin({ operationId, ...broadcastOperation(owed), resumable: true }, at, w)
      await operations.apply(operationId, { type: "sent", txHash }, w)
    })
  } finally {
    operations.release(operationId)
  }
}

export type OwnBroadcastStores = OweSentStores & {
  db: BroadcastWrites["db"]
  sipaDeposits: BroadcastWrites["store"]
  operations: BroadcastWrites["operations"]
}

export function ownBroadcast(
  session: OwnBroadcastStores,
  address: string,
  owed: Omit<OwedBroadcast, "operationId">,
) {
  const { db, sipaDeposits: store, operations, page } = session
  const writes = { db, store, operations, now: () => page.now() }
  const job = () => broadcastJob(store.view.get().records, address)
  return {
    job,
    async replace(): Promise<void> {
      if (job()) await dropBroadcast(writes, address)
    },
    owe: (txHash: string) => oweSentBroadcast(session, address, owed, txHash),
    async land(): Promise<void> {
      const held = job()
      if (held) await landBroadcast(writes, held)
    },
  }
}
