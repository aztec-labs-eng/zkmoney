import { bestEffort } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { opfsAvailable } from "@obsidion/front-core/opfs"
import { walletDatabasesExist } from "./walletStorage"

/**
 * Whether this origin held no wallet database when the page started: a first visit, or a private
 * window. Only then is nothing stored that could change the first screen, so it may show before
 * the wallet database opens. The wallet's entry builds one per page.
 */
export interface FreshOrigin {
  /** Checked once per page, before this page opens a wallet database of its own. */
  check(): Promise<boolean>
  /** Undefined until known; a listing that fails counts as not fresh. */
  readonly fresh: ReadonlyStore<boolean | undefined>
}

export function createFreshOrigin(): FreshOrigin {
  const fresh = memoryStore<boolean | undefined>(undefined)
  let check: Promise<boolean> | undefined
  return {
    check() {
      if (!check) {
        check = bestEffort(
          "storage.unavailable",
          (async () => {
            // Without OPFS the wallet database lives in memory: nothing is stored here.
            if (!(await opfsAvailable())) return true
            return !(await walletDatabasesExist())
          })(),
        ).then((fresh) => fresh ?? false)
        void check.then(fresh.set)
      }
      return check
    },
    fresh: fresh.readonly,
  }
}
