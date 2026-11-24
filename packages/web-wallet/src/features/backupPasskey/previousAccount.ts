import type { ObsidionWallet } from "@obsidion/sdk"
import {
  PreviousAccountWatcher,
  type PreviousAccountParts,
  type PreviousAccountReads,
} from "@obsidion/wallet-features/engine/backupPasskey/previousAccountWatcher"

declare module "@obsidion/front-core" {
  interface SignInDeps {
    /** A rotated wallet's previous account, whose history its own scans read. */
    previousAccount?: {
      /** Serves the session whose parts these are; the answer lets go of it. */
      serve(parts: PreviousAccountParts): () => void
      /** Finds the account and saves it for the feed and the bell; undefined while there is none. */
      locate(wallet: ObsidionWallet): Promise<string | undefined>
      /** The account once the PXE can read its events; undefined while there is none. */
      registeredAddress(wallet: ObsidionWallet): Promise<string | undefined>
      /** Records the deposits it was paid, claiming nothing; answers whether the scan read all. */
      readHistory(wallet: ObsidionWallet): Promise<boolean>
    }
  }
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1710
let watcher: PreviousAccountWatcher | undefined

/** The page's watcher. */
export function getPreviousAccountWatcher(): PreviousAccountWatcher {
  watcher ??= new PreviousAccountWatcher()
  return watcher
}

/** Test seam: the next `getPreviousAccountWatcher` builds a fresh watcher, over `reads` where given. */
// eslint-disable-next-line local/test-export -- ZKM-1710
export function resetPreviousAccountWatcherForTests(reads?: PreviousAccountReads): void {
  watcher?.stop()
  watcher = reads && new PreviousAccountWatcher(reads)
}
