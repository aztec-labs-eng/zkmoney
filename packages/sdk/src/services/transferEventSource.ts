/**
 * Chain-native source of the wallet's view of the oxide token: the account-scoped private
 * `Transfer` events (with their `meta` decoded) and the private balance. `ObsidionWallet.getPrivateEvents`
 * syncs PXE first, so each scan is also the note-discovery trigger; `readBalance` deliberately
 * does not sync again, so a scan tick reads events and balance at one anchor. Consumed by
 * front-core's `TransferEventScanner` / `WalletSyncCoordinator`.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { OxideTokenContract, type Transfer as TransferEvent } from "@obsidion/contracts"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { decodeTransferMeta } from "./transferMeta.js"

/** One decoded `Transfer` event addressed to the scanned account. */
export interface ScannedTransferEvent {
  txHash: string
  from: string
  to: string
  /** Raw base-unit amount. */
  amount: string
  blockNumber: number
  requestId?: string
  senderTag?: string
  memo?: string
}

export interface TransferEventSource {
  headBlock(): Promise<number>
  /** Events in `[fromBlock, toBlockExclusive)` scoped to the account. */
  listIncoming(fromBlock: number, toBlockExclusive: number): Promise<ScannedTransferEvent[]>
  /** Block timestamp (ms); `undefined` falls back to the scan time. */
  blockTimestampMs?(blockNumber: number): Promise<number | undefined>
  /**
   * PXE's synced block — the highest block whose events `listIncoming` can actually see. The
   * scanner never persists its cursor past this. 0 before the first sync; rejects on an
   * operational fault so the tick fails and backs off. Absent means head is authoritative.
   */
  anchorBlock?(): Promise<number>
  /**
   * The account's private balance at the PXE's current anchor. Never syncs: called after
   * `listIncoming` so the balance and the events describe the same block.
   */
  readBalance(): Promise<bigint>
}

export function createTransferEventSource(deps: {
  wallet: ObsidionWallet
  tokenAddress: string
  accountAddress: string
  /** `TokenService.readBalanceAssumingSynced` for the same account. */
  readBalance: () => Promise<bigint>
}): TransferEventSource {
  const contractAddress = AztecAddress.fromStringUnsafe(deps.tokenAddress)
  const scope = AztecAddress.fromStringUnsafe(deps.accountAddress)
  return {
    headBlock: async () => Number(await deps.wallet.node.getBlockNumber()),
    async listIncoming(fromBlock, toBlockExclusive) {
      const events = await deps.wallet.getPrivateEvents<TransferEvent>(
        OxideTokenContract.events.Transfer,
        {
          contractAddress,
          fromBlock: BlockNumber(fromBlock),
          toBlock: BlockNumber(toBlockExclusive),
          scopes: [scope],
        },
      )
      return events.map(
        ({ event, metadata }): ScannedTransferEvent => ({
          txHash: metadata.txHash.toString(),
          from: event.from.toString(),
          to: event.to.toString(),
          amount: BigInt(event.amount).toString(),
          blockNumber: Number(metadata.l2BlockNumber),
          ...decodeTransferMeta(event.meta),
        }),
      )
    },
    async anchorBlock() {
      try {
        const header = await deps.wallet.pxe.getSyncedBlockHeader()
        return Number(header.globalVariables.blockNumber.toString())
      } catch (err) {
        // PXE throws this shape only before the first sync ("not-yet-synchronized PXE"); anything
        // else is a real store/backend fault and must fail the tick, not masquerade as anchor 0.
        if (err instanceof Error && err.message.includes("not-yet-synchronized")) return 0
        throw err
      }
    },
    readBalance: deps.readBalance,
    async blockTimestampMs(blockNumber) {
      try {
        const block = await deps.wallet.node.getBlockData(BlockNumber(blockNumber))
        const ts = block?.header.globalVariables.timestamp
        return ts === undefined ? undefined : Number(ts) * 1000
      } catch {
        return undefined
      }
    },
  }
}
