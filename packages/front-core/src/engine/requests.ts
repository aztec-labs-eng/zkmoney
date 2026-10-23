import { REQUEST_STORAGE_KEY } from "../core/storages/storage-constants"
import type { SipaLinkPreimage } from "../core/paymentRequest/requestInlineCodec"
import { sipaDepositFulfillsRequest } from "../core/paymentRequest/sipaRequestFulfillment"
import type { SIPADepositRecord } from "../core/services/deposits/SIPADepositStore"
import type { Contact } from "../core/storages/ContactStorage"
import type { TokenTransaction, Transaction } from "../types/transactions"
import { fulfillmentSatisfiesRequest } from "../xmtp/RequestReceiver"
import { persistentStore } from "./persistentStore"
import { bestEffort } from "./errors"
import type { KvStore } from "./kv"
import { derived, type ReadonlyStore } from "./store"
import type { Sourced } from "./legacyStore"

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
  /** A Receive code minted without an amount: kept out of the requests the feed lists. */
  unlisted?: boolean
}

/** A request as screens read it: its status with the payment folded in. */
export interface PaymentRequest extends Omit<StoredRequest, "status"> {
  status: RequestStatus
}

export interface Requests {
  /** Every saved request with its status as the chain has it, oldest first. */
  readonly view: ReadonlyStore<readonly PaymentRequest[]>
  readonly ready: Promise<void>
  /** The latest write, saved or not. */
  get(id: string): StoredRequest | undefined
  /** Every write resolves once durable. */
  add(request: StoredRequest): Promise<void>
  /** `inserted: false` when a row with the id exists: a re-delivered request is a no-op. */
  addIfAbsent(request: StoredRequest): Promise<{ inserted: boolean }>
  decline(id: string): Promise<{ applied: boolean }>
  cancel(id: string): Promise<{ applied: boolean }>
  markReminded(id: string, at: number): Promise<{ applied: boolean }>
  remove(id: string): Promise<void>
}

type SipaEvidence = Pick<
  SIPADepositRecord,
  | "phase"
  | "sipaAddress"
  | "amount"
  | "netAmount"
  | "fee"
  | "claimTxHash"
  | "sweepTxHash"
  | "sweeps"
>

/** Each claimed sweep at a deposit address is one payment; an address funded again keeps its past ones. */
function sipaPayments(record: SipaEvidence): SipaEvidence[] {
  const current = record.sweepTxHash?.toLowerCase()
  const past = (record.sweeps ?? [])
    .filter((sweep) => sweep.sweepTxHash.toLowerCase() !== current)
    .map((sweep) => ({
      phase: "claimed" as const,
      sipaAddress: record.sipaAddress,
      amount: "0",
      netAmount: sweep.netAmount,
      sweepTxHash: sweep.sweepTxHash,
    }))
  return record.phase === "claimed" ? [...past, record] : past
}

/** What pays a request: the activity rows and the SIPA deposits. */
export interface RequestPayments {
  rows: readonly Transaction[]
  deposits: readonly SipaEvidence[]
}

export interface RequestsDeps {
  kv: KvStore
  payments: ReadonlyStore<RequestPayments>
  /** Lowercase ids of Receive codes minted without an amount, from before the flag was stored. */
  legacyUnlisted?: () => Iterable<string>
}

/** What the user, or the payer, does to a request. */
export type RequestEvent = { type: "decline" } | { type: "cancel" } | { type: "remind"; at: number }

/**
 * The one place a stored request changes; `undefined` leaves it as it is. Only a request that reads
 * pending moves: a paid one stays paid whatever is done to it after, and a declined or cancelled one
 * stays so. Only an outgoing request is reminded.
 */
export function requestTransition(
  row: StoredRequest,
  event: RequestEvent,
  resolved: RequestStatus,
): StoredRequest | undefined {
  if (resolved !== "pending") return undefined
  switch (event.type) {
    case "decline":
      return { ...row, status: "declined" }
    case "cancel":
      return { ...row, status: "cancelled" }
    case "remind":
      return row.direction === "outgoing" ? { ...row, remindedAt: event.at } : undefined
  }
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

function withUnlisted(
  records: [string, StoredRequest][],
  unlisted: ReadonlySet<string>,
): [string, StoredRequest][] {
  return records.map(([id, row]) => [
    id,
    unlisted.has(id.toLowerCase()) ? { ...row, unlisted: true } : row,
  ])
}

export function createRequests({ kv, payments, legacyUnlisted }: RequestsDeps): Requests {
  const collection = persistentStore<StoredRequest>(kv, {
    scope: "acct",
    name: "requests",
    version: 2,
    kind: "authoritative",
    migrate: (from, saved, kv) => {
      if (from !== undefined && from !== 1) throw new Error(`requests: unknown version ${from}`)
      const records = from === undefined ? legacyRequests(kv.getItem(REQUEST_STORAGE_KEY)) : []
      for (const [id, row] of saved) records.push([id, row as StoredRequest])
      return { records: withUnlisted(records, new Set(legacyUnlisted?.() ?? [])) }
    },
  })
  const { records, get } = collection
  const list = derived([records], (map) =>
    [...map.values()].sort((a, b) => a.createdAt - b.createdAt),
  )
  const view = derived([list, payments], resolveRequests)
  const save = (request: StoredRequest) => kv.batch(() => collection.put(request.id, request))
  const apply = async (id: string, event: RequestEvent) => {
    const row = get(id)
    // The chain's word comes from the saved view; the user's from the latest write.
    const paid =
      row?.status === "paid" || view.get().find((r) => r.id === id)?.status === "fulfilled"
    const next =
      row && requestTransition(row, event, paid ? "fulfilled" : (row.status as RequestAction))
    if (!next) return { applied: false }
    await save(next)
    return { applied: true }
  }

  return {
    view,
    ready: collection.ready,
    get,
    add: save,
    async addIfAbsent(request) {
      if (get(request.id)) return { inserted: false }
      await save(request)
      return { inserted: true }
    },
    decline: (id) => apply(id, { type: "decline" }),
    cancel: (id) => apply(id, { type: "cancel" }),
    markReminded: (id, at) => apply(id, { type: "remind", at }),
    remove: (id) => kv.batch(() => collection.remove(id)),
  }
}

const lower = (value: string | undefined) => value?.toLowerCase()

/**
 * Each request with its status as the chain has it, whatever the user did to it since. A migrated
 * `paid` request is paid. An incoming request is paid while a send carrying its id in
 * `Transfer.meta` has not failed. An outgoing one is paid by a receive carrying its id, from its
 * contact when it names one, that covers the token and amount. A claimed deposit to a request
 * link's address pays one request there, the live one before a cancelled one, the newest first, and
 * no request whose payment another already counts.
 */
export function resolveRequests(
  stored: readonly StoredRequest[],
  payments: RequestPayments,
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
  for (const record of payments.deposits.flatMap(sipaPayments)) {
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

/** The receive that paid a fulfilled request, when one did. */
export function fulfillingReceive(
  request: Pick<PaymentRequest, "fulfillmentTxHash">,
  rows: readonly Transaction[],
): TokenTransaction | undefined {
  const hash = lower(request.fulfillmentTxHash)
  if (!hash) return undefined
  return rows.find(
    (row): row is TokenTransaction => row.action === "receive" && lower(row.txHash) === hash,
  )
}

export type ApprovalContact = Pick<Contact, "address" | "addressKind" | "autoAdded">

/**
 * The payers to make full contacts: each sent the receive that paid an outgoing request of this
 * wallet's, and is still a contact the wallet added. Paying a request is how a requester approves
 * who answered.
 */
export function payersToApprove(
  requests: readonly PaymentRequest[],
  rows: readonly Transaction[],
  contacts: readonly ApprovalContact[],
): string[] {
  const added = new Set(
    contacts
      .filter((c) => c.autoAdded && (c.addressKind ?? "aztec-l2") === "aztec-l2")
      .map((c) => c.address.toLowerCase()),
  )
  const payers = new Map<string, string>()
  for (const request of requests) {
    if (request.direction !== "outgoing" || request.status !== "fulfilled") continue
    const tx = fulfillingReceive(request, rows)
    if (!tx?.senderL2Address || lower(tx.requestId) !== lower(request.id)) continue
    const payer = tx.senderL2Address
    if (added.has(payer.toLowerCase())) payers.set(payer.toLowerCase(), payer)
  }
  return [...payers.values()]
}

export interface PayerApprovalDeps {
  requests: ReadonlyStore<readonly PaymentRequest[]>
  rows: ReadonlyStore<readonly Transaction[]>
  contacts: ReadonlyStore<Sourced<readonly ApprovalContact[]>>
  approve(l2Address: string): Promise<unknown>
}

/**
 * Approves every payer `payersToApprove` names, on start and on every change of what it reads, so
 * an approval that failed runs again. Returns the stop.
 */
export function watchPayerApprovals(deps: PayerApprovalDeps): () => void {
  const due = derived(
    [deps.requests, deps.rows, deps.contacts] as const,
    (requests, rows, contacts) =>
      contacts.loaded ? payersToApprove(requests, rows, contacts.value) : [],
  )
  const running = new Set<string>()
  const run = () => {
    for (const payer of due.get()) {
      const key = payer.toLowerCase()
      if (running.has(key)) continue
      running.add(key)
      void bestEffort("unknown", deps.approve(payer)).finally(() => running.delete(key))
    }
  }
  const stop = due.subscribe(run)
  run()
  return stop
}

/** A reminder blocks the next one for this long. */
export const REMIND_INTERVAL_MS = 12 * 60 * 60 * 1000

export function remindedRecently(remindedAt: number | undefined, now: number): boolean {
  return remindedAt !== undefined && now - remindedAt < REMIND_INTERVAL_MS
}
