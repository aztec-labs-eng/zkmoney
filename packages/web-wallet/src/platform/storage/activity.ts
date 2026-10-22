/**
 * The active account's activity store, over the rollup's wallet database under the account's
 * namespace. It is opened again when the account or the database changes, since it holds that
 * account's rows in memory. A receive that pays one of the account's requests makes its payer a
 * full contact.
 */
import {
  ContactStorage,
  bestEffort,
  createActivity,
  getActiveNetworkId,
  globalEventEmitter,
  payerToApprove,
  prefixedKv,
  switched,
  useStore,
  type Activity,
  type KvStore,
  type ReadonlyStore,
  type TokenTransaction,
  type Transaction,
} from "@obsidion/front-core"
import { getActiveStorageId, onActiveStorageIdChange } from "./activeStorage"
import { requestsView } from "./requests"
import { WEB_STORAGE_PREFIX } from "./storageKeys"
import { walletStorage, walletStoreGeneration } from "./walletStorage"

function onIncoming(tx: TokenTransaction): void {
  globalEventEmitter.emitIncomingTransfer(tx)
  const payer = payerToApprove(requestsView().get(), tx)
  if (payer) void bestEffort("unknown", ContactStorage.get().approveAutoAdded(payer))
}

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
    onIncoming,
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
export const activityRows = switched(currentActivity, (activity) => activity.rows)

export function useActivityRows(): readonly Transaction[] {
  return useStore(activityRows)
}
