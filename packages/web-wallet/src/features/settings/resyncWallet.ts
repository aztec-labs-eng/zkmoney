/**
 * The web half of "Resync wallet": quiesce the chain sync and the deposit sync so PXE goes quiet
 * and no visibility change or poll restarts them, reset the derived chain view through front-core,
 * delete the OPFS PXE store this tab booted, then reload so `PxeBoot`
 * opens a fresh store and PXE syncs again from the deploy block. `delete()` runs on the open store:
 * it drains the queue, removes the database, terminates the worker and releases the pool's Web
 * Lock, whereas a store that was closed first ignores `delete()`. A store another tab owns is never
 * touched, because this tab could not have booted one.
 */
import {
  WalletSyncCoordinator,
  resyncLocalChainState,
  type IStorageAdapter,
} from "@obsidion/front-core"
import { getBootedPxeStore } from "../../ui/PxeBoot"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

export interface ResyncScope {
  /** `balanceScope(network, accountCompleteAddress)`. */
  scope: string
  networkId: string
  accountAddress: string
}

/** The store handle the wipe needs (`AztecSQLiteOPFSStore`). */
export interface PxeStoreHandle {
  delete(): Promise<void>
}

export interface ResyncWalletDeps {
  store: PxeStoreHandle | undefined
  stopSync(): Promise<void>
  storage: IStorageAdapter
  reload(): void
}

export const NO_STORE_MESSAGE =
  "This tab has no open wallet store to reset. Reload the page and try again."

/** Quiesces the transfer scanner, then the deposit sync; each waits for its pass in flight. */
export async function stopWalletSync(): Promise<void> {
  await WalletSyncCoordinator.quiesce()
  await getSipaDepositGateway().quiesce()
}

/** Lifts `stopWalletSync` after a failed resync; neither loop restarts on its own. */
export function resumeWalletSync(): void {
  WalletSyncCoordinator.resume()
  getSipaDepositGateway().resume()
}

export function defaultResyncWalletDeps(): ResyncWalletDeps {
  return {
    store: getBootedPxeStore(),
    stopSync: stopWalletSync,
    storage: webStorage,
    reload: () => window.location.reload(),
  }
}

export async function resyncWallet(
  target: ResyncScope,
  deps: ResyncWalletDeps = defaultResyncWalletDeps(),
): Promise<void> {
  const { store } = deps
  if (!store) throw new Error(NO_STORE_MESSAGE)
  await deps.stopSync()
  await resyncLocalChainState({
    ...target,
    storage: deps.storage,
    wipePxeStore: () => store.delete(),
  })
  deps.reload()
}
