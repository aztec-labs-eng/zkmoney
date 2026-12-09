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

/** What owing a broadcast this page sends reads and writes. */
export interface OweSentStores {
  db: Pick<Database, "write">
  sipaDeposits: Pick<SipaDeposits, "ready" | "apply">
  operations: Pick<Operations, "view" | "begin" | "apply" | "release">
  page: { now(): number }
}

/**
 * Owes the broadcast of `address` that this page sends itself, once `txHash` is known and before
 * the node takes the tx. The job is owed `sent`, and its Operation begins holding the hash, in one
 * write. An address that already owes a broadcast keeps it, and a write that fails leaves nothing,
 * so no Operation outlives its job.
 */
export async function oweSentBroadcast(
  session: OweSentStores,
  address: string,
  owed: Omit<OwedBroadcast, "operationId">,
  txHash: string,
): Promise<void> {
  const { db, sipaDeposits, operations } = session
  const at = session.page.now()
  const operationId = `broadcast_${address.toLowerCase()}_${at}`
  // Opened outside the write: each store opens through a write of its own.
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
    // Sent, or never saved: either way this page runs nothing under it.
    operations.release(operationId)
  }
}

/** What the broadcast this page sends reads and writes. */
export type OwnBroadcastStores = OweSentStores & {
  db: BroadcastWrites["db"]
  sipaDeposits: BroadcastWrites["store"]
  operations: BroadcastWrites["operations"]
}

/**
 * The broadcast of `address` that this page sends itself. `replace` drops the job the address owes,
 * `owe` owes this page's own once its hash is known, and `land` lands the job. Each changes a job
 * and its Operation in one write, so no Operation outlives its job.
 */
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
