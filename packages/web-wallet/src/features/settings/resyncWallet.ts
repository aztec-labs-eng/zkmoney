/**
 * The web half of "Resync wallet": stop the chain sync so PXE goes quiet, reset the derived chain
 * view through front-core, close and delete the OPFS PXE store this tab booted, then reload so
 * `PxeBoot` opens a fresh store and PXE syncs again from the deploy block. Closing before deleting
 * releases the pool's Web Lock in this tab; a store another tab owns is never touched, because this
 * tab could not have booted one.
 */
import {
  WalletSyncCoordinator,
  resyncLocalChainState,
  type IStorageAdapter,
} from "@obsidion/front-core"
import { getBootedPxeStore } from "../../ui/PxeBoot"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

export interface ResyncScope {
  /** `balanceScope(network, accountCompleteAddress)`. */
  scope: string
  networkId: string
  accountAddress: string
}

/** The store handle the wipe needs; `AztecSQLiteOPFSStore` provides both. */
export interface PxeStoreHandle {
  close(): Promise<void>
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

export function defaultResyncWalletDeps(): ResyncWalletDeps {
  return {
    store: getBootedPxeStore(),
    stopSync: () => WalletSyncCoordinator.stopActive(),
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
    wipePxeStore: async () => {
      await store.close()
      await store.delete()
    },
  })
  deps.reload()
}
