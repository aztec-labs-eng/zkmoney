/**
 * Full local chain resync: the recovery for notes PXE dropped from finalized blocks. PXE keeps its
 * tag indexes for those blocks, so approving the signer afterwards does not bring the notes back;
 * only a fresh sync from an empty store re-runs note validation against the approved key.
 *
 * Resets exactly the derived chain view: the transfer-scan cursor, the scope's cached balance rows
 * and the `noteDropped` flags, records the wipe for the deposit records, then wipes the platform's
 * PXE store. That store is shared by every account on the device and holds the deposit capsules
 * `store_deposit` wrote, so each account forgets its claim tracking before its next deposit scan
 * (`reconcilePxeStoreWipe`) and stores its deposits again. Keys, identity, contacts, deposit
 * history, requests, notifications and settings are not touched. The platform owns the store wipe
 * (and the reload that follows it), since closing the store is what releases its lock.
 */

import type { IStorageAdapter } from "../storages/adapter"
import { BalanceStorage } from "../storages/BalanceStorage"
import { TransactionStorage } from "../storages/TransactionStorage"
import { markPxeStoreWiped } from "./pxeStoreWipe"
import { transferScanCursorKey } from "./transactions/TransferEventScanner"

export interface ResyncLocalChainStateArgs {
  /** Closes and deletes the PXE store; runs last, after every local row is cleared. */
  wipePxeStore(): Promise<void>
  storage: IStorageAdapter
  /** `balanceScope(network, accountCompleteAddress)`, the key of the cached balance rows. */
  scope: string
  /** Rollup L1 address: the transfer-scan cursor's network segment and the wipe record's key. */
  networkId: string
  /** The account's L2 address, the transfer-scan cursor's account segment. */
  accountAddress: string
  /** Stores to reset; default to the singletons. Test seam. */
  stores?: {
    balances?: Pick<BalanceStorage, "clearScope">
    transactions?: Pick<TransactionStorage, "clearNoteDropped">
  }
}

export async function resyncLocalChainState(args: ResyncLocalChainStateArgs): Promise<void> {
  const balances = args.stores?.balances ?? BalanceStorage.get(args.storage)
  const transactions = args.stores?.transactions ?? TransactionStorage.get(args.storage)
  await args.storage.removeItem(
    transferScanCursorKey({ networkId: args.networkId, accountAddress: args.accountAddress }),
  )
  await balances.clearScope(args.scope)
  await transactions.clearNoteDropped()
  await markPxeStoreWiped(args.storage, args.networkId)
  await args.wipePxeStore()
}
