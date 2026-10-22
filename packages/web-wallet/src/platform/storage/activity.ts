/**
 * The active account's activity store, over the rollup's wallet database under the account's
 * namespace. It is opened again when the account or the database changes, since it holds that
 * account's rows in memory.
 */
import {
  createActivity,
  getActiveNetworkId,
  globalEventEmitter,
  prefixedKv,
  useStore,
  type Activity,
  type ReadonlyStore,
  type Transaction,
} from "@obsidion/front-core"
import { getActiveStorageId, onActiveStorageIdChange } from "./activeStorage"
import { WEB_STORAGE_PREFIX } from "./storageKeys"
import { walletStorage, walletStoreGeneration } from "./walletStorage"

let open: { generation: number; scope: string | null; activity: Activity } | undefined

export function getActivity(): Activity {
  const generation = walletStoreGeneration()
  const scope = getActiveStorageId()
  if (open?.generation === generation && open.scope === scope) return open.activity
  const activity = createActivity({
    kv: prefixedKv(walletStorage, WEB_STORAGE_PREFIX + (scope ? `${scope}.` : "")),
    networkId: getActiveNetworkId,
    onIncoming: (tx) => globalEventEmitter.emitIncomingTransfer(tx),
  })
  open = { generation, scope, activity }
  return activity
}

const currentActivity: ReadonlyStore<Activity> = {
  get: getActivity,
  subscribe: onActiveStorageIdChange,
}

/** The active account's rows, oldest first. */
export function useActivityRows(): readonly Transaction[] {
  return useStore(useStore(currentActivity).rows)
}
