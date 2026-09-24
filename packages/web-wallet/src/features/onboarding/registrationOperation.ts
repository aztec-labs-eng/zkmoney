/**
 * The bell's row for a registration deposit: one operation per funded registration SIPA, from the
 * deposit landing until the Registry confirms the name. Oxide's relayer sweeps the deposit, not
 * this tab, so the operation is chain-owned (`sent`) from the start: a reload never fails it, and
 * the detection tick, not a receipt, ends it.
 */
import { isTerminalRegistrationPhase, type PendingRegistrationRecord } from "@obsidion/front-core"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { getOperationStore } from "../operations/operations"

export function registrationOperationId(sipaAddress: string): string {
  return `registration:${sipaAddress.toLowerCase()}`
}

/** Funds are at the address, or already left it for the portal: the name is on its way. */
function registering(record: PendingRegistrationRecord): boolean {
  return (
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined ||
    record.sweepTxHash !== undefined
  )
}

/**
 * Bring the active scope's registration operations in line with its records: a funded open record
 * has a running operation, a confirmed one's has settled, and any other ending, a recovered
 * deposit, or a record that is gone takes the operation away, since Home's own rows report those.
 * Ids follow the SIPA address, so ticks and reloads never duplicate one.
 */
export async function syncRegistrationOperations(
  records: readonly PendingRegistrationRecord[],
): Promise<void> {
  const store = getOperationStore()
  await store.load()
  const scope = getActiveStorageId()
  const known = new Set<string>()
  for (const record of records) {
    const operationId = registrationOperationId(record.sipaAddress)
    known.add(operationId)
    const operation = store.get(operationId)
    if (operation?.endedAt !== undefined) continue
    if (isTerminalRegistrationPhase(record.phase)) {
      if (!operation) continue
      if (record.phase === "confirmed") await store.settle(operationId)
      else await store.remove(operationId)
    } else if (!registering(record)) {
      if (operation) await store.remove(operationId)
    } else if (!operation) {
      await store.begin({ operationId, flow: "registration", summary: `@${record.tag}`, scope })
      // The sweep is an L1 transaction with no L2 hash to look up: the tick ends the record.
      await store.markSent(operationId)
      store.release(operationId)
    }
  }
  for (const operation of store.list()) {
    if (operation.flow !== "registration" || operation.scope !== scope) continue
    if (operation.endedAt !== undefined || known.has(operation.operationId)) continue
    await store.remove(operation.operationId)
  }
}
