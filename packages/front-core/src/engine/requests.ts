import { REQUEST_STORAGE_KEY } from "../core/storages/storage-constants"
import type { SipaLinkPreimage } from "../core/paymentRequest/requestInlineCodec"
import { sipaDepositFulfillsRequest } from "../core/paymentRequest/sipaRequestFulfillment"
import type { SIPADepositRecord } from "../core/services/deposits/SIPADepositStore"
import type { TokenTransaction, Transaction } from "../types/transactions"
import { fulfillmentSatisfiesRequest } from "../xmtp/RequestReceiver"
import { persistentStore } from "./persistentStore"
import type { KvStore } from "./kv"
import { derived, type ReadonlyStore } from "./store"

export type RequestDirection = "outgoing" | "incoming"

/** What the user, or the payer, did with a request. */
export type RequestAction = "pending" | "declined" | "cancelled"

/**
 * `paid`: paid before payments were read from the chain. Only the migration writes it, and the
 * request reads fulfilled for good.
 */
export type StoredStatus = RequestAction | "paid"

/** `fulfilled` is not stored for new requests: `resolveRequests` reads it from the chain. */
export type RequestStatus = RequestAction | "fulfilled"

/** `contact`: announced to a saved contact over XMTP. `link`: a shareable `…/request#…` link. */
export type RequestKind = "contact" | "link"

export interface StoredRequest {
  id: string
  /** Bare tag (no leading `@`, no `.zk.money`); empty for a link. */
  contactTag: string
  /** USD amount as a number. */
  amount: number
  asset: string
  direction: RequestDirection
  status: StoredStatus
  createdAt: number
  note?: string
  kind?: RequestKind
  tokenAddress?: string
  /** Base units, stringified. `"0"` is any amount. */
  amountAtomic?: string
  /** The exponent `amountAtomic` was scaled by. */
  tokenDecimals?: number
  expiresAt?: number
  networkId?: string
  /** Requester's tag at mint time, preferred when re-minting a share URL. */
  requesterTag?: string
  requesterAddress?: string
  /** Self-broadcast L1 SIPA at mint time. */
  sipaAddress?: string
  sipaPreimage?: SipaLinkPreimage
  /** When the payer was last reminded (epoch ms). */
  remindedAt?: number
  /** The payment's tx hash; unset while a paying send has none yet. Stored only on `paid`. */
  fulfillmentTxHash?: string
}

/** A request as screens read it: its status with the payment folded in. */
export interface PaymentRequest extends Omit<StoredRequest, "status"> {
  status: RequestStatus
}

export interface Requests {
  /** Oldest first. */
  readonly list: ReadonlyStore<readonly StoredRequest[]>
  readonly ready: Promise<void>
  get(id: string): StoredRequest | undefined
  /** Every write resolves once durable. */
  add(request: StoredRequest): Promise<void>
  /** `inserted: false` when a row with the id exists: a re-delivered request is a no-op. */
  addIfAbsent(request: StoredRequest): Promise<{ inserted: boolean }>
  /** Pending only. */
  decline(id: string): Promise<{ applied: boolean }>
  cancel(id: string): Promise<{ applied: boolean }>
  /** Pending outgoing only. */
  markReminded(id: string, at: number): Promise<{ applied: boolean }>
  remove(id: string): Promise<void>
}

type LegacyRequest = Omit<StoredRequest, "status"> & { status: RequestStatus }

/** The legacy blob's rows. A paid row stays paid, with its payment's hash where it had one. */
function legacyRequests(raw: string | null): [string, StoredRequest][] {
  if (raw === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const rows = (parsed as { requests?: unknown })?.requests
  if (!Array.isArray(rows)) return []
  const out = new Map<string, StoredRequest>()
  for (const legacy of rows as LegacyRequest[]) {
    if (typeof legacy?.id !== "string" || out.has(legacy.id)) continue
    const { fulfillmentTxHash, status, ...row } = legacy
    const paid = status === "fulfilled"
    out.set(row.id, {
      ...row,
      status: paid ? "paid" : status,
      kind: row.kind ?? "contact",
      ...(paid && fulfillmentTxHash ? { fulfillmentTxHash } : {}),
    })
  }
  return [...out]
}

export function createRequests(kv: KvStore): Requests {
  const collection = persistentStore<StoredRequest>(kv, {
    scope: "acct",
    name: "requests",
    version: 1,
    kind: "authoritative",
    migrate: (from, saved, kv) => {
      if (from !== undefined) throw new Error(`requests: unknown version ${from}`)
      const records = legacyRequests(kv.getItem(REQUEST_STORAGE_KEY))
      for (const [id, row] of saved) records.push([id, row as StoredRequest])
      return { records }
    },
  })
  const { records } = collection
  const list = derived([records], (map) =>
    [...map.values()].sort((a, b) => a.createdAt - b.createdAt),
  )
  const save = (request: StoredRequest) => kv.batch(() => collection.put(request.id, request))
  const transition = async (
    id: string,
    allowed: (row: StoredRequest) => boolean,
    change: (row: StoredRequest) => StoredRequest,
  ) => {
    const row = records.get().get(id)
    if (!row || !allowed(row)) return { applied: false }
    await save(change(row))
    return { applied: true }
  }
  const pending = (row: StoredRequest) => row.status === "pending"

  return {
    list,
    ready: collection.ready,
    get: (id) => records.get().get(id),
    add: save,
    async addIfAbsent(request) {
      if (records.get().has(request.id)) return { inserted: false }
      await save(request)
      return { inserted: true }
    },
    decline: (id) => transition(id, pending, (row) => ({ ...row, status: "declined" })),
    cancel: (id) => transition(id, pending, (row) => ({ ...row, status: "cancelled" })),
    markReminded: (id, at) =>
      transition(
        id,
        (row) => pending(row) && row.direction === "outgoing",
        (row) => ({ ...row, remindedAt: at }),
      ),
    remove: (id) => kv.batch(() => collection.remove(id)),
  }
}

type SipaEvidence = Pick<
  SIPADepositRecord,
  "phase" | "sipaAddress" | "amount" | "netAmount" | "fee" | "claimTxHash" | "sweepTxHash"
>

const lower = (value: string | undefined) => value?.toLowerCase()

/**
 * Each request with its status as the chain has it. A migrated `paid` request is paid. An incoming
 * request is paid while a send
 * carrying its id in `Transfer.meta` has not failed. A pending outgoing one is paid by a receive
 * carrying its id, from its contact when it names one, that covers the token and amount. A claimed
 * deposit to a request link's address pays one request there, the live one before a cancelled one,
 * the newest first, and no request whose payment another already counts.
 */
export function resolveRequests(
  stored: readonly StoredRequest[],
  payments: { rows: readonly Transaction[]; deposits: readonly SipaEvidence[] },
): PaymentRequest[] {
  const byRequest = new Map<string, Transaction[]>()
  for (const tx of payments.rows) {
    const id = lower((tx as { requestId?: string }).requestId)
    if (!id || tx.status === "failed") continue
    byRequest.set(id, [...(byRequest.get(id) ?? []), tx])
  }
  const paid = new Map<string, string | undefined>()
  for (const request of stored) {
    if (request.status === "paid") {
      paid.set(request.id, request.fulfillmentTxHash)
      continue
    }
    const txs = byRequest.get(request.id.toLowerCase()) ?? []
    if (request.direction === "incoming") {
      const send = txs.find((tx) => tx.action === "send")
      if (send) paid.set(request.id, send.txHash || undefined)
      continue
    }
    if (request.status !== "pending") continue
    const tag = lower(request.contactTag)
    const receive = txs.find(
      (tx): tx is TokenTransaction =>
        tx.action === "receive" &&
        !!tx.txHash &&
        (!tag || tag === lower((tx as TokenTransaction).from)) &&
        fulfillmentSatisfiesRequest(request, tx as TokenTransaction),
    )
    if (receive) paid.set(request.id, receive.txHash)
  }

  const used = new Set([...paid.values()].flatMap((hash) => (hash ? [hash.toLowerCase()] : [])))
  const rank = (r: StoredRequest) => (r.status === "cancelled" ? 0 : 1)
  for (const record of payments.deposits) {
    if (record.phase !== "claimed") continue
    const txHash = record.claimTxHash ?? record.sweepTxHash
    const address = record.sipaAddress.toLowerCase()
    const consumed = txHash
      ? used.has(txHash.toLowerCase())
      : stored.some((r) => paid.has(r.id) && lower(r.sipaAddress) === address)
    if (consumed) continue
    const request = stored
      .filter((r) => !paid.has(r.id) && sipaDepositFulfillsRequest(record, r))
      .sort((a, b) => rank(b) - rank(a) || b.createdAt - a.createdAt)[0]
    if (!request) continue
    paid.set(request.id, txHash)
    if (txHash) used.add(txHash.toLowerCase())
  }

  return stored.map(({ status, ...request }) =>
    paid.has(request.id)
      ? { ...request, status: "fulfilled", fulfillmentTxHash: paid.get(request.id) }
      : { ...request, status: status as RequestAction },
  )
}

/** The receives whose `Transfer.meta` named this request. */
export function receivesForRequest(
  rows: readonly Transaction[],
  requestId: string,
): TokenTransaction[] {
  const id = requestId.toLowerCase()
  return rows.filter(
    (tx): tx is TokenTransaction =>
      tx.action === "receive" && lower((tx as TokenTransaction).requestId) === id,
  )
}

/**
 * The payer a receive makes a full contact: it pays a pending outgoing request of this wallet's,
 * which is how a requester approves who answered.
 */
export function payerToApprove(
  requests: readonly PaymentRequest[],
  tx: TokenTransaction,
): string | undefined {
  const id = lower(tx.requestId)
  if (!id || !tx.senderL2Address) return undefined
  const request = requests.find((r) => r.id.toLowerCase() === id && r.direction === "outgoing")
  return request?.status === "fulfilled" && lower(request.fulfillmentTxHash) === lower(tx.txHash)
    ? tx.senderL2Address
    : undefined
}

/** A reminder blocks the next one for this long. */
export const REMIND_INTERVAL_MS = 12 * 60 * 60 * 1000

export function remindedRecently(remindedAt: number | undefined, now: number): boolean {
  return remindedAt !== undefined && now - remindedAt < REMIND_INTERVAL_MS
}
