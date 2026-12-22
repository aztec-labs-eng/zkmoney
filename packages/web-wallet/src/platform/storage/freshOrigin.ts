import { bestEffort } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { opfsAvailable } from "@obsidion/front-core/opfs"
import { walletDatabasesExist } from "./walletStorage"

export interface FreshOrigin {
  check(): Promise<boolean>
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
