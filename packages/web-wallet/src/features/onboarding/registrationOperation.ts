/**
 * The bell's rows for a registration, one operation per stage and per SIPA. The broadcast that
 * publishes the deposit address is this tab's: it proves and sends (`local`), and its row ends the
 * moment the bundler holds it or the attempt dies. The registration itself starts once the deposit
 * lands: oxide's relayer sweeps it, not this tab, so that operation is chain-owned (`sent`, with no
 * L2 hash) from the start, a reload never fails it, and the detection tick ends it with the record.
 */
import { isTerminalRegistrationPhase, type PendingRegistrationRecord } from "@obsidion/front-core"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { getOperationStore } from "../operations/operations"

export function registrationOperationId(sipaAddress: string): string {
  return `registration:${sipaAddress.toLowerCase()}`
}

export function registrationBroadcastOperationId(sipaAddress: string): string {
  return `registration-broadcast:${sipaAddress.toLowerCase()}`
}

/** The failed row's text: the detection tick re-sends a broadcast that never landed. */
export const BROADCAST_NOT_SENT = "The wallet will try again."

/** Funds are at the address, or already left it for the portal: the name is on its way. */
function registering(record: PendingRegistrationRecord): boolean {
  return (
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined ||
    record.sweepTxHash !== undefined
  )
}

/**
 * Bring the active scope's registration operations in line with its records. A broadcast in
 * flight has a running operation, one that landed has settled it, one that ended without landing
 * has failed it, and a later attempt replaces that row; an attempt begun by a page that is gone
 * (before `pageLoadedAt`) died with it and is failed as interrupted. A funded open record has a
 * running registration operation, a confirmed one's has settled, and any other ending, a recovered
 * deposit, or a record that is gone takes the operations away, since Home's own rows report those.
 * Ids follow the SIPA address, so ticks and reloads never duplicate one. Syncs run one at a time,
 * in call order: a change that lands while an earlier sync is still writing is applied after it,
 * never under it.
 */
export function syncRegistrationOperations(
  records: readonly PendingRegistrationRecord[],
  pageLoadedAt: number = performance.timeOrigin,
): Promise<void> {
  const run = queued.then(() => syncNow(records, pageLoadedAt))
  queued = run.catch(() => {})
  return run
}

let queued: Promise<void> = Promise.resolve()

async function syncNow(
  records: readonly PendingRegistrationRecord[],
  pageLoadedAt: number,
): Promise<void> {
  const store = getOperationStore()
  await store.load()
  const scope = getActiveStorageId()
  const known = new Set<string>()
  let interrupted = false
  const running = (operationId: string) => {
    const operation = store.get(operationId)
    return operation && operation.endedAt === undefined ? operation : null
  }
  for (const record of records) {
    const terminal = isTerminalRegistrationPhase(record.phase)
    const broadcastId = registrationBroadcastOperationId(record.sipaAddress)
    known.add(broadcastId)
    const attempt = record.broadcastStartedAt
    if (terminal) {
      if (running(broadcastId)) await store.remove(broadcastId)
    } else if (record.broadcast) {
      if (running(broadcastId)) await store.settle(broadcastId)
    } else if (attempt !== undefined) {
      const broadcast = store.get(broadcastId)
      if (!broadcast || (broadcast.endedAt !== undefined && broadcast.startedAt < attempt)) {
        if (broadcast) await store.remove(broadcastId)
        await store.begin(
          {
            operationId: broadcastId,
            flow: "registration-broadcast",
            summary: `@${record.tag}`,
            scope,
          },
          attempt,
        )
        await store.markProving(broadcastId, attempt)
        if (attempt < pageLoadedAt) interrupted = true
      }
    } else if (running(broadcastId)?.state === "local") {
      await store.fail(broadcastId, BROADCAST_NOT_SENT)
    }

    const operationId = registrationOperationId(record.sipaAddress)
    known.add(operationId)
    const operation = store.get(operationId)
    if (operation?.endedAt !== undefined) continue
    if (terminal) {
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
  if (interrupted) await store.failInterrupted(pageLoadedAt)
  for (const operation of store.list()) {
    if (operation.scope !== scope) continue
    if (operation.flow !== "registration" && operation.flow !== "registration-broadcast") continue
    if (operation.endedAt !== undefined || known.has(operation.operationId)) continue
    await store.remove(operation.operationId)
  }
}
