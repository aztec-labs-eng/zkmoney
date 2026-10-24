/**
 * The account's activity on a retired rollup, read once through its source generation and filed as
 * the live rollup's is: transfers by the scanner that files every incoming transfer, silently, so
 * they get the same rows and the same attribution; withdrawals and deposits as the source wallet's
 * own rescans rebuild them, carried over as the retired-database import carries records. The source
 * head never moves, so one pass is the whole history: the pass that reaches it leaves a marker, and
 * the replay never runs again for that account, network and token. A pass that falls short leaves
 * none, and the next boot tries again. Each marker is read before the source, so a finished replay
 * reads nothing; the writes run while no account switch may commit.
 */
import type { SourceTransfer } from "@obsidion/core/types"
import type { IStorageAdapter } from "../storages/adapter"
import type { WithdrawalRecord } from "../services/bridge/types"
import type { WithdrawalStorage } from "../services/bridge/WithdrawalStorage"
import {
  isSettledSipaPhase,
  type SIPADepositRecord,
  type SIPADepositStore,
} from "../services/deposits/SIPADepositStore"
import {
  TransferEventScanner,
  type TransferEventScannerOptions,
  type TransferEventSource,
  type TransferScanContext,
} from "../services/transactions/TransferEventScanner"
import { logger } from "src/utils/logger"

export const HISTORIC_REPLAY_DONE_KEY = "@obsidion/historic-replay/done/v1"

/** A scanner source over transfers already read: head is the last block any of them is in. */
export function historicTransferSource(transfers: readonly SourceTransfer[]): TransferEventSource {
  const head = transfers.reduce((max, t) => Math.max(max, t.blockNumber), 0)
  const times = new Map(transfers.map((t) => [t.blockNumber, t.timestampMs]))
  return {
    headBlock: async () => head,
    listIncoming: async (from, toExclusive) =>
      transfers.filter((t) => t.blockNumber >= from && t.blockNumber < toExclusive),
    blockTimestampMs: async (block) => times.get(block),
  }
}

export interface HistoricTransferReplayDeps
  extends Pick<
    TransferEventScannerOptions,
    "storage" | "transactionStore" | "tags" | "contacts" | "token"
  > {
  /** The retired network's id: the rows' stamp and the marker's scope. */
  networkId: string
  context: Omit<TransferScanContext, "networkId" | "endpointScope">
  /** Read only when the marker is absent. */
  transfers: () => Promise<readonly SourceTransfer[]>
  /** Runs the writes while no account switch may commit; absent, they run as they are. */
  holdSession?: <T>(fn: () => Promise<T>) => Promise<T>
}

/** True once the pass reached the source head and left its marker; null when already done. */
export async function replayHistoricTransfers(
  deps: HistoricTransferReplayDeps,
): Promise<boolean | null> {
  const storage: IStorageAdapter = deps.storage
  const key = [
    HISTORIC_REPLAY_DONE_KEY,
    deps.networkId,
    deps.token.address.toLowerCase(),
    deps.context.accountAddress.toLowerCase(),
  ].join("/")
  if ((await storage.getItem(key)) !== null) return null
  const transfers = await deps.transfers()
  const writes = async () => {
    let caughtUp = transfers.length === 0
    if (!caughtUp) {
      const scanner = new TransferEventScanner({
        source: historicTransferSource(transfers),
        storage,
        transactionStore: deps.transactionStore,
        tags: deps.tags,
        contacts: deps.contacts,
        token: deps.token,
        silent: true,
        onCaughtUp: () => {
          caughtUp = true
        },
      })
      try {
        // One cursor per token: two tokens on one retired rollup must each start at block 1.
        await scanner.start({
          ...deps.context,
          networkId: deps.networkId,
          endpointScope: deps.token.address.toLowerCase(),
        })
      } finally {
        scanner.stop()
      }
    }
    if (caughtUp) {
      await storage.setItem(key, JSON.stringify({ at: Date.now(), transfers: transfers.length }))
    }
    return caughtUp
  }
  return deps.holdSession ? deps.holdSession(writes) : writes()
}

export interface HistoricRecordReplayDeps {
  storage: Pick<IStorageAdapter, "getItem" | "setItem">
  /** The retired network's id: the records' stamp and the marker's scope. */
  networkId: string
  /** The retired deployment's token, the marker's scope. */
  token: string
  accountAddress: string
  /** Read only when the marker is absent: the source wallet's records, plain. */
  records: () => Promise<unknown[]>
  /** Runs the writes while no account switch may commit; absent, they run as they are. */
  holdSession?: <T>(fn: () => Promise<T>) => Promise<T>
}

const doneKey = (kind: string, deps: HistoricRecordReplayDeps) =>
  [
    HISTORIC_REPLAY_DONE_KEY,
    kind,
    deps.networkId,
    deps.token.toLowerCase(),
    deps.accountAddress.toLowerCase(),
  ].join("/")

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const isWithdrawalRecord = (value: unknown): value is WithdrawalRecord =>
  isRecord(value) &&
  typeof value.localId === "string" &&
  typeof value.l2TxHash === "string" &&
  typeof value.phase === "string"

const isSipaDepositRecord = (value: unknown): value is SIPADepositRecord =>
  isRecord(value) && typeof value.sipaAddress === "string" && typeof value.phase === "string"

/**
 * Files the burns the source wallet rebuilt. Each lands at `finalizing_l1` with the retired
 * network's id: a burn on a frozen rollup is proven, and the tracker reads its release on the
 * record's own portal, as for any retired deployment. A burn the source could not bind to its
 * withdrawal id would never settle here, so it is left out and no marker is written. Returns the
 * records created; null when already done.
 */
export async function replayHistoricWithdrawals(
  deps: HistoricRecordReplayDeps & {
    store: Pick<WithdrawalStorage, "load" | "getByL2TxHash" | "create">
  },
): Promise<WithdrawalRecord[] | null> {
  const key = doneKey("withdrawals", deps)
  if ((await deps.storage.getItem(key)) !== null) return null
  const records = (await deps.records()).filter(isWithdrawalRecord)
  const writes = async () => {
    await deps.store.load()
    const created: WithdrawalRecord[] = []
    let complete = true
    for (const record of records) {
      if (deps.store.getByL2TxHash(record.l2TxHash!)) continue
      if (!record.withdrawalId) {
        logger.warn(`[historicReplay] burn ${record.l2TxHash} has no withdrawal id yet`)
        complete = false
        continue
      }
      // ponytail: a burn the frozen portal never released stays here; the upgrade reports it pending.
      created.push(
        await deps.store.create(
          { ...record, networkId: deps.networkId, phase: "finalizing_l1" },
          { strict: true },
        ),
      )
    }
    if (complete) {
      await deps.storage.setItem(key, JSON.stringify({ at: Date.now(), records: records.length }))
    }
    return created
  }
  return deps.holdSession ? deps.holdSession(writes) : writes()
}

/**
 * Files the deposits the source wallet's sync found settled, with the retired network's id, as the
 * retired-database import files them; one still moving is the upgrade's to report. Returns the
 * records created; null when already done.
 */
export async function replayHistoricDeposits(
  deps: HistoricRecordReplayDeps & { store: Pick<SIPADepositStore, "load" | "get" | "create"> },
): Promise<number | null> {
  const key = doneKey("deposits", deps)
  if ((await deps.storage.getItem(key)) !== null) return null
  const records = (await deps.records()).filter(isSipaDepositRecord)
  const writes = async () => {
    await deps.store.load()
    let created = 0
    for (const record of records) {
      if (!isSettledSipaPhase(record.phase) || deps.store.get(record.sipaAddress)) continue
      const { sipaAddress, ...rest } = record
      const stored = await deps.store.create(
        sipaAddress,
        { ...rest, networkId: deps.networkId },
        { strict: true },
      )
      if (stored) created++
    }
    await deps.storage.setItem(key, JSON.stringify({ at: Date.now(), records: records.length }))
    return created
  }
  return deps.holdSession ? deps.holdSession(writes) : writes()
}
