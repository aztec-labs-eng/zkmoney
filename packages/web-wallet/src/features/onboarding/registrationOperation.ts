/**
 * The bell's rows for a registration, one operation per stage and per SIPA, none before the
 * deposit lands: until then the wallet owes the user nothing and its background proof is not
 * theirs to watch. Once funds are at the address: the broadcast that registers them is this tab's
 * (`local`, ending when the bundler holds it or the attempt dies); the sweep and the claim are
 * oxide's relayer's and the chain's, so those operations are chain-owned (`sent`, with no L2 hash)
 * from the start, a reload never fails them, and the detection tick ends them with the record.
 */
import { isTerminalRegistrationPhase, type PendingRegistrationRecord } from "@obsidion/front-core"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { getOperationStore, type OperationFlow } from "../operations/operations"

/** The claim: from the sweep until the Registry names the account. */
export function registrationOperationId(sipaAddress: string): string {
  return `registration:${sipaAddress.toLowerCase()}`
}

export function registrationBroadcastOperationId(sipaAddress: string): string {
  return `registration-broadcast:${sipaAddress.toLowerCase()}`
}

export function registrationSweepOperationId(sipaAddress: string): string {
  return `registration-sweep:${sipaAddress.toLowerCase()}`
}

/** The failed row's text: the detection tick re-sends a broadcast that never landed. */
export const BROADCAST_NOT_SENT = "The wallet will try again."

/** Funds are at the address, or already left it for the portal: the name is on its way. */
function funded(record: PendingRegistrationRecord): boolean {
  return (
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined ||
    record.sweepTxHash !== undefined
  )
}

const swept = (record: PendingRegistrationRecord): boolean =>
  record.sweptAt !== undefined || record.sweepTxHash !== undefined

/**
 * Bring the active scope's registration operations in line with its records. On a funded record a
 * broadcast in flight has a running operation, one that landed has settled it, one that ended
 * without landing has failed it, and a later attempt replaces that row; an attempt begun by a page
 * that is gone (before `pageLoadedAt`) died with it and is failed as interrupted. The sweep runs
 * from the funds landing until the sweep is seen, the claim from there until the Registry confirms
 * the name, which settles whatever was running. Any other ending, a recovered deposit, or a record
 * that is gone takes the operations away, since Home's own rows report those. Ids follow the SIPA
 * address, so ticks and reloads never duplicate one. Syncs run one at a time, in call order: a
 * change that lands while an earlier sync is still writing is applied after it, never under it.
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

const STAGES: readonly OperationFlow[] = [
  "registration-broadcast",
  "registration-sweep",
  "registration",
]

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
  /** A chain-owned stage: nothing in this tab runs it, so the tick, not a receipt, ends it. */
  const beginChainOwned = async (operationId: string, flow: OperationFlow, tag: string) => {
    await store.begin({ operationId, flow, summary: `@${tag}`, scope })
    await store.markSent(operationId)
    store.release(operationId)
  }
  for (const record of records) {
    const terminal = isTerminalRegistrationPhase(record.phase)
    const confirmed = record.phase === "confirmed"
    const live = funded(record) && !terminal
    const broadcastId = registrationBroadcastOperationId(record.sipaAddress)
    const sweepId = registrationSweepOperationId(record.sipaAddress)
    const claimId = registrationOperationId(record.sipaAddress)
    for (const id of [broadcastId, sweepId, claimId]) known.add(id)

    const attempt = record.broadcastStartedAt
    if (!live) {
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

    const sweep = store.get(sweepId)
    const claim = store.get(claimId)
    if (confirmed) {
      // The ending is worth a row wherever the bell was watching a stage; a record confirmed with
      // nothing running here is Home's to report.
      const watched = sweep?.endedAt === undefined && sweep !== null
      if (watched) await store.settle(sweepId)
      if (claim?.endedAt === undefined && (claim || watched)) {
        if (!claim) await beginChainOwned(claimId, "registration", record.tag)
        await store.settle(claimId)
      }
      continue
    }
    if (!live) {
      if (running(sweepId)) await store.remove(sweepId)
      if (running(claimId)) await store.remove(claimId)
      continue
    }
    if (swept(record)) {
      if (running(sweepId)) await store.settle(sweepId)
      if (!claim) await beginChainOwned(claimId, "registration", record.tag)
    } else if (!sweep) {
      await beginChainOwned(sweepId, "registration-sweep", record.tag)
    }
  }
  if (interrupted) await store.failInterrupted(pageLoadedAt)
  for (const operation of store.list()) {
    if (operation.scope !== scope || !STAGES.includes(operation.flow as OperationFlow)) continue
    if (operation.endedAt !== undefined || known.has(operation.operationId)) continue
    await store.remove(operation.operationId)
  }
}
