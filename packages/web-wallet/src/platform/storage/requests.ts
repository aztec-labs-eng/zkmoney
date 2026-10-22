/**
 * The active account's payment requests, over the rollup's wallet database under the account's
 * namespace, opened again when the account or the database changes. Each request reads its
 * payment from the activity rows and the SIPA deposits.
 */
import {
  SIPADepositStore,
  createRequests,
  derived,
  prefixedKv,
  legacyRecords,
  switched,
  type Loaded,
  type PaymentRequest,
  type ReadonlyStore,
  type RequestPayments,
  type Requests,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { activityRows } from "./activity"
import { getActiveStorageId, onActiveStorageIdChange } from "./activeStorage"
import { WEB_STORAGE_PREFIX } from "./storageKeys"
import { webStorage } from "./WebStorageAdapter"
import { walletStorage, walletStoreGeneration } from "./walletStorage"

/** Ids of the Receive codes minted without an amount, kept apart from the requests. Read only. */
const LEGACY_UNLISTED_KEY = "webwallet.receiveCode.unlisted"

function legacyUnlisted(): string[] {
  try {
    const parsed: unknown = JSON.parse(walletStorage.getItem(LEGACY_UNLISTED_KEY) ?? "[]")
    return Array.isArray(parsed) ? parsed.map((id) => String(id).toLowerCase()) : []
  } catch {
    return []
  }
}

let deposits: ReadonlyStore<Loaded<SIPADepositRecord>> | undefined

/** The SIPA deposit records, hydrating from the first read on. */
export function depositRecords(): ReadonlyStore<Loaded<SIPADepositRecord>> {
  return (deposits ??= legacyRecords(SIPADepositStore.get(webStorage)))
}

let payments: ReadonlyStore<RequestPayments> | undefined

const requestPayments = () =>
  (payments ??= derived([activityRows, depositRecords()] as const, (rows, sipa) => ({
    rows,
    deposits: sipa.records,
  })))

let open: { generation: number; scope: string | null; requests: Requests } | undefined

export function getRequests(): Requests {
  const generation = walletStoreGeneration()
  const scope = getActiveStorageId()
  if (open?.generation === generation && open.scope === scope) return open.requests
  const requests = createRequests({
    kv: prefixedKv(walletStorage, WEB_STORAGE_PREFIX + (scope ? `${scope}.` : "")),
    payments: requestPayments(),
    legacyUnlisted,
  })
  open = { generation, scope, requests }
  return requests
}

const currentRequests: ReadonlyStore<Requests> = {
  get: getRequests,
  subscribe: onActiveStorageIdChange,
}

/** Every request with its status as the chain has it. */
export const requestsView = switched(currentRequests, (requests) => requests.view)

export function findRequest(id: string): PaymentRequest | undefined {
  return requestsView.get().find((request) => request.id === id)
}
