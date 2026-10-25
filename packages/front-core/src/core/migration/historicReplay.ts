/**
 * The account's activity on a retired rollup, read once through its source generation and filed as
 * the live rollup's is: transfers by the scanner that files every incoming transfer, silently;
 * withdrawals and deposits as the source wallet's own rescans rebuild them. The source head never
 * moves, so one pass is the whole history, and the pass that reaches it marks itself done per kind,
 * account, network and token.
 */
import type { SourceTransfer } from "@obsidion/core/types"
import type { IStorageAdapter } from "../storages/adapter"
import type { WithdrawalRecord } from "../services/bridge/types"
import type { WithdrawalStorage } from "../services/bridge/WithdrawalStorage"
import type { SIPADepositStore } from "../services/deposits/SIPADepositStore"
import {
  TransferEventScanner,
  type TransferEventScannerOptions,
  type TransferEventSource,
  type TransferScanContext,
} from "../services/transactions/TransferEventScanner"
import {
  fileHistoricDeposits,
  fileHistoricWithdrawals,
  isSipaDepositRecord,
  isWithdrawalRecord,
  markedPass,
  type MarkedPass,
} from "./historicFiling"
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

export interface HistoricReplayScope extends Pick<MarkedPass, "storage" | "holdSession"> {
  /** The retired network's id: the records' stamp and the marker's scope. */
  networkId: string
  /** The retired deployment's token, the marker's scope. */
  token: string
  accountAddress: string
}

const pass = (kind: string, scope: HistoricReplayScope): MarkedPass => ({
  storage: scope.storage,
  holdSession: scope.holdSession,
  key: [
    HISTORIC_REPLAY_DONE_KEY,
    kind,
    scope.networkId,
    scope.token.toLowerCase(),
    scope.accountAddress.toLowerCase(),
  ].join("/"),
})

export interface HistoricTransferReplayDeps
  extends Omit<HistoricReplayScope, "storage" | "token" | "accountAddress">,
    Pick<TransferEventScannerOptions, "transactionStore" | "tags" | "contacts" | "token"> {
  /** Holds the marker and the scanner's cursor. */
  storage: IStorageAdapter
  context: Omit<TransferScanContext, "networkId" | "endpointScope">
  /** Read only when the marker is absent. */
  transfers: () => Promise<readonly SourceTransfer[]>
}

/** True once the pass reached the source head and left its marker; null when already done. */
export function replayHistoricTransfers(deps: HistoricTransferReplayDeps): Promise<boolean | null> {
  const scope = { ...deps, token: deps.token.address, accountAddress: deps.context.accountAddress }
  return markedPass(pass("transfers", scope), deps.transfers, async (transfers) => {
    let caughtUp = transfers.length === 0
    if (!caughtUp) {
      const scanner = new TransferEventScanner({
        source: historicTransferSource(transfers),
        storage: deps.storage,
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
    return { value: caughtUp, marker: caughtUp ? { transfers: transfers.length } : null }
  })
}

export interface HistoricRecordReplayDeps extends HistoricReplayScope {
  /** Read only when the marker is absent: the source wallet's records, plain. */
  records: () => Promise<unknown[]>
}

/**
 * Files the burns the source wallet rebuilt. Each lands at `finalizing_l1` with the retired
 * network's id: a burn on a frozen rollup is proven, and the tracker reads its release on the
 * record's own portal, as for any retired deployment. A burn the source could not bind to its
 * withdrawal id would never settle here, so it is left out and no marker is written. Returns the
 * records created; null when already done.
 */
export function replayHistoricWithdrawals(
  deps: HistoricRecordReplayDeps & {
    store: Pick<WithdrawalStorage, "load" | "get" | "getByL2TxHash" | "create">
  },
): Promise<WithdrawalRecord[] | null> {
  return markedPass(
    pass("withdrawals", deps),
    async () => (await deps.records()).filter(isWithdrawalRecord),
    async (records) => {
      const bound = records.filter((record) => record.withdrawalId)
      for (const record of records) {
        if (!record.withdrawalId)
          logger.warn(`[historicReplay] burn ${record.l2TxHash} has no withdrawal id yet`)
      }
      // ponytail: a burn the frozen portal never released stays here; the upgrade reports it pending.
      const { created } = await fileHistoricWithdrawals(
        deps.store,
        bound.map((record) => ({ ...record, networkId: deps.networkId, phase: "finalizing_l1" })),
      )
      const complete = bound.length === records.length
      return { value: created, marker: complete ? { records: records.length } : null }
    },
  )
}

/**
 * Files the deposits the source wallet's sync found settled, with the retired network's id, as the
 * retired-database import files them; one still moving is the upgrade's to report. Returns the
 * records created; null when already done.
 */
export function replayHistoricDeposits(
  deps: HistoricRecordReplayDeps & { store: Pick<SIPADepositStore, "load" | "get" | "create"> },
): Promise<number | null> {
  return markedPass(
    pass("deposits", deps),
    async () => (await deps.records()).filter(isSipaDepositRecord),
    async (records) => {
      const { created } = await fileHistoricDeposits(
        deps.store,
        records.map((record) => ({ ...record, networkId: deps.networkId })),
      )
      return { value: created, marker: { records: records.length } }
    },
  )
}
