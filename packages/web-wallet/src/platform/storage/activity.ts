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
  type KvStore,
  type ReadonlyStore,
  type Transaction,
} from "@obsidion/front-core"
import { getActiveStorageId, onActiveStorageIdChange } from "./activeStorage"
import { WEB_STORAGE_PREFIX } from "./storageKeys"
import { walletStorage, walletStoreGeneration } from "./walletStorage"

let open:
  | {
      generation: number
      scope: string | null
      kv: KvStore
      activity: Activity
      ended: AbortController
    }
  | undefined

function current(): NonNullable<typeof open> {
  const generation = walletStoreGeneration()
  const scope = getActiveStorageId()
  if (open?.generation === generation && open.scope === scope) return open
  // What the last account opened stops hearing commits.
  open?.ended.abort()
  const ended = new AbortController()
  const prefix = WEB_STORAGE_PREFIX + (scope ? `${scope}.` : "")
  const kv = prefixedKv(walletStorage, prefix, ended.signal)
  const activity = createActivity({
    kv,
    networkId: getActiveNetworkId,
    onIncoming: (tx) => globalEventEmitter.emitIncomingTransfer(tx),
  })
  open = { generation, scope, kv, activity, ended }
  return open
}

export function getActivity(): Activity {
  return current().activity
}

/**
 * The account's namespace in the wallet database, where its activity rows live: a scan cursor kept
 * here saves with them.
 */
export function getAccountKv(): KvStore {
  return current().kv
}

const currentActivity: ReadonlyStore<Activity> = {
  get: getActivity,
  subscribe: onActiveStorageIdChange,
}

/** The active account's rows, oldest first. */
export function useActivityRows(): readonly Transaction[] {
  return useStore(useStore(currentActivity).rows)
}
