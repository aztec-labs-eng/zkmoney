/**
 * The account's transfers on a retired rollup, read once through its source generation and filed by
 * the scanner that files every incoming transfer, so a retired network's history gets the same rows
 * and the same attribution as the live one, silently. The source head never moves, so one pass is
 * the whole history: the pass that reaches it leaves a marker, and the replay never runs again for
 * that account, network and token. A pass that falls short leaves none, and the next boot tries
 * again. The marker is read before the transfers, so a finished replay reads nothing; the writes run
 * while no account switch may commit.
 */
import type { SourceTransfer } from "@obsidion/core/types"
import type { IStorageAdapter } from "../storages/adapter"
import {
  TransferEventScanner,
  type TransferEventScannerOptions,
  type TransferEventSource,
  type TransferScanContext,
} from "../services/transactions/TransferEventScanner"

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
