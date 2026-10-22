/**
 * The active account's payment requests, over the rollup's wallet database under the account's
 * namespace, opened again when the account or the database changes. `requestsView` reads each
 * request's payment in from the activity rows and the SIPA deposits.
 */
import {
  SIPADepositStore,
  createRequests,
  derived,
  prefixedKv,
  legacyRecords,
  resolveRequests,
  switched,
  type Loaded,
  type PaymentRequest,
  type ReadonlyStore,
  type Requests,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { activityRows } from "./activity"
import { getActiveStorageId, onActiveStorageIdChange } from "./activeStorage"
import { WEB_STORAGE_PREFIX } from "./storageKeys"
import { webStorage } from "./WebStorageAdapter"
import { walletStorage, walletStoreGeneration } from "./walletStorage"

let open: { generation: number; scope: string | null; requests: Requests } | undefined

export function getRequests(): Requests {
  const generation = walletStoreGeneration()
  const scope = getActiveStorageId()
  if (open?.generation === generation && open.scope === scope) return open.requests
  const requests = createRequests(
    prefixedKv(walletStorage, WEB_STORAGE_PREFIX + (scope ? `${scope}.` : "")),
  )
  open = { generation, scope, requests }
  return requests
}

const currentRequests: ReadonlyStore<Requests> = {
  get: getRequests,
  subscribe: onActiveStorageIdChange,
}

let deposits: ReadonlyStore<Loaded<SIPADepositRecord>> | undefined

/** The SIPA deposit records, hydrating from the first read on. */
export function depositRecords(): ReadonlyStore<Loaded<SIPADepositRecord>> {
  return (deposits ??= legacyRecords(SIPADepositStore.get(webStorage)))
}

let view: ReadonlyStore<readonly PaymentRequest[]> | undefined

/** Every request with its status as the chain has it. */
export function requestsView(): ReadonlyStore<readonly PaymentRequest[]> {
  return (view ??= derived(
    [
      switched(currentRequests, (requests) => requests.list),
      activityRows,
      depositRecords(),
    ] as const,
    (stored, rows, sipa) => resolveRequests(stored, { rows, deposits: sipa.records }),
  ))
}

export function findRequest(id: string): PaymentRequest | undefined {
  return requestsView()
    .get()
    .find((request) => request.id === id)
}
