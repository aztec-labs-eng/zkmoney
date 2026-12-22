import { metaRequestId } from "@obsidion/sdk"
import { bestEffort, WalletError } from "../errors"
import type { SipaLinkPreimage } from "../../core/paymentRequest/requestInlineCodec"
import { sipaDepositFulfillsRequest } from "../../core/paymentRequest/sipaRequestFulfillment"
import { sipaPaymentIndex } from "../../core/services/deposits/sipaCredits"
import type { SipaDeposit } from "../deposits/sipaDeposits"
import type { TokenTransaction, Transaction } from "../../types/transactions"
import { fulfillmentSatisfiesRequest } from "../../xmtp/RequestReceiver"
import type { Database, Reads, Write } from "../store/database"
import { loadRecords, persistentStore } from "../store/persistentStore"
import type { Milestones } from "../runtime/milestones"
import { task, type Task } from "../runtime/runtime"
import { derived, type ReadonlyStore } from "../store/store"
import { migrateRequests } from "../../storageMigrations/requests"
import { declinedIncoming, overBudget } from "./requestRetention"

export type RequestDirection = "outgoing" | "incoming"

export type RequestAction = "pending" | "declined" | "cancelled"

export type StoredStatus = RequestAction | "paid"

export type RequestStatus = RequestAction | "fulfilled"

export type RequestKind = "contact" | "link"

export interface StoredRequest {
  id: string
  contactTag: string
  asset: string
  direction: RequestDirection
  status: StoredStatus
  createdAt: number
  note?: string
  kind?: RequestKind
  tokenAddress?: string
  amountAtomic: string
  tokenDecimals: number
  expiresAt?: number
  networkId?: string
  requesterTag?: string
  requesterAddress?: string
  sipaAddress?: string
  sipaPreimage?: SipaLinkPreimage
  remindedAt?: number
  cancelledAt?: number
  fulfillmentTxHash?: string
  unlisted?: boolean
  payerApproved?: boolean
  shortLink?: string
  split?: { index: number; share: number }
  paidOutside?: boolean
  claimedPaid?: { method: number; at: number }
  splitShare?: boolean
}

export interface PaymentRequest extends Omit<StoredRequest, "status"> {
  status: RequestStatus
  paidByDeposit?: { sipaAddress: string; inboxIndex?: string }
}

export interface Requests {
  readonly view: ReadonlyStore<readonly PaymentRequest[]>
  readonly loaded: ReadonlyStore<boolean>
  readonly settled: ReadonlyStore<boolean>
  readonly ready: Promise<void>
  all(): Promise<readonly PaymentRequest[]>
  get(id: string, w?: Write): Promise<StoredRequest | undefined>
  add(request: StoredRequest, w?: Write): Promise<void>
  addIfAbsent(request: StoredRequest, w?: Write): Promise<{ inserted: boolean }>
  addIncoming(request: StoredRequest): Promise<{ inserted: boolean; overBudget?: true }>
  trimIncoming(): Promise<boolean>
  decline(id: string): Promise<{ applied: boolean }>
  cancel(id: string, at: number, w?: Write): Promise<{ applied: boolean }>
  markReminded(id: string, at: number): Promise<{ applied: boolean }>
  markPayerApproved(id: string): Promise<{ applied: boolean }>
  setShortLink(id: string, shortLink: string): Promise<{ applied: boolean }>
  list(id: string): Promise<{ applied: boolean }>
  markPaidOutside(id: string, w?: Write): Promise<{ applied: boolean }>
  claimPaidAnotherWay(id: string, method: number, at: number): Promise<{ applied: boolean }>
  setDepositAddress(id: string, sipaAddress: string): Promise<{ applied: boolean }>
  remove(id: string, w?: Write): Promise<void>
}

type SipaEvidence = Pick<
  SipaDeposit,
  | "phase"
  | "sipaAddress"
  | "amountAtomic"
  | "netAmount"
  | "fee"
  | "sweepTxHash"
  | "sweeps"
  | "inboxIndex"
  | "claimedInboxIndexes"
> &
  Partial<Pick<SipaDeposit, "startTime">> & {
    l2Token?: string
  }

function sipaPayments(record: SipaEvidence): SipaEvidence[] {
  const current = sipaPaymentIndex(record)
  const past = (record.sweeps ?? [])
    .filter((sweep) => sweep.inboxIndex !== current)
    .map((sweep) => ({
      phase: "claimed" as const,
      sipaAddress: record.sipaAddress,
      amountAtomic: sweep.netAmount,
      netAmount: sweep.netAmount,
      sweepTxHash: sweep.sweepTxHash,
      inboxIndex: sweep.inboxIndex,
      startTime: sweep.settledAt,
      l2Token: sweep.l2Token,
    }))
  return record.phase === "claimed" ? [...past, record] : past
}

export interface RequestPayments {
  rows: readonly Transaction[]
  deposits: readonly SipaEvidence[]
}

export interface RequestsDeps {
  db: Database
  payments: ReadonlyStore<RequestPayments & { loaded: boolean; failed: boolean }>
  legacy?: Pick<Reads, "get">
  milestones: Pick<Milestones, "reached">
}

export type RequestEvent =
  | { type: "decline" }
  | { type: "cancel"; at: number }
  | { type: "remind"; at: number }
  | { type: "payerApproved" }
  | { type: "shortLink"; shortLink: string }
  | { type: "list" }
  | { type: "paidOutside" }
  | { type: "claimPaid"; method: number; at: number }
  | { type: "depositAddress"; sipaAddress: string }

export function requestTransition(
  row: StoredRequest,
  event: RequestEvent,
  resolved: RequestStatus,
): StoredRequest | undefined {
  if (event.type === "shortLink") return { ...row, shortLink: event.shortLink }
  if (event.type === "payerApproved") {
    return resolved === "fulfilled" && !row.payerApproved
      ? { ...row, payerApproved: true }
      : undefined
  }
  if (resolved !== "pending") return undefined
  switch (event.type) {
    case "decline":
      return row.direction === "incoming" ? declinedIncoming(row) : { ...row, status: "declined" }
    case "cancel":
      return { ...row, status: "cancelled", cancelledAt: event.at }
    case "remind":
      return row.direction === "outgoing" ? { ...row, remindedAt: event.at } : undefined
    case "list":
      return row.unlisted ? { ...row, unlisted: false } : undefined
  }
  if (row.direction !== "outgoing" || row.unlisted) return undefined
  switch (event.type) {
    case "paidOutside":
      return { ...row, paidOutside: true }
    case "claimPaid": {
      if (row.claimedPaid) return undefined
      return { ...row, claimedPaid: { method: event.method, at: event.at } }
    }
    case "depositAddress":
      return !row.split || lower(row.sipaAddress) === lower(event.sipaAddress)
        ? undefined
        : { ...row, sipaAddress: event.sipaAddress }
  }
}

export function createRequests({ db, payments, legacy, milestones }: RequestsDeps): Requests {
  const PREFIX = "acct/requests"
  const store = persistentStore<StoredRequest>(db, {
    prefix: PREFIX,
    version: 5,
    id: (request) => request.id,
    migrate: (from, w) => migrateRequests(from, w, { db, prefix: PREFIX, legacy }),
    load: "all",
  })
  const resolve = (rows: readonly StoredRequest[], paid: RequestPayments) =>
    resolveRequests(
      [...rows].sort((a, b) => a.createdAt - b.createdAt),
      paid,
    )
  const resolved = derived([store.view, payments] as const, (saved, paid) => ({
    records: resolve(saved.records, paid),
    loaded: saved.loaded && paid.loaded,
    failed: saved.failed || paid.failed,
  }))
  const view = derived([resolved], ({ records }) => records)
  const all = () => loadRecords(resolved)
  const writing = async <T>(w: Write | undefined, fn: (w: Write) => Promise<T>): Promise<T> => {
    if (w) return fn(w)
    await store.ready
    return db.write(fn)
  }
  const holdingPayments = async <T>(fn: () => Promise<T>): Promise<T> => {
    const off = payments.subscribe(() => {})
    try {
      return await fn()
    } finally {
      off()
    }
  }
  const paidAmong = (rows: readonly StoredRequest[]) => {
    const paid = payments.get()
    return milestones.reached("historyAtHead") && paid.loaded && !paid.failed
      ? new Set(resolve(rows, paid).flatMap((r) => (r.status === "fulfilled" ? [r.id] : [])))
      : undefined
  }
  const apply = async (id: string, event: RequestEvent, w?: Write) => {
    const fulfilled = (await all()).find((r) => r.id === id)?.status === "fulfilled"
    return writing(w, async (w) => {
      const row = await store.get(id, w)
      const paid = row?.status === "paid" || fulfilled
      const next =
        row && requestTransition(row, event, paid ? "fulfilled" : (row.status as RequestAction))
      if (!next) return { applied: false }
      await store.put(next, w)
      return { applied: true }
    })
  }

  return {
    view,
    loaded: derived([resolved], ({ loaded, failed }) => loaded && !failed),
    settled: derived(
      [store.view, payments] as const,
      (saved, paid) => (saved.loaded || saved.failed) && (paid.loaded || paid.failed),
    ),
    ready: store.ready,
    all,
    get: store.get,
    add: store.put,
    addIfAbsent: (request, w) =>
      writing(w, async (w) => {
        if (await store.get(request.id, w)) return { inserted: false }
        await store.put(request, w)
        return { inserted: true }
      }),
    addIncoming: (request) =>
      holdingPayments(async () => {
        await bestEffort("storage.unavailable", all())
        return writing(undefined, async (w) => {
          if (await store.get(request.id, w)) return { inserted: false }
          const rows = [...store.view.get().records, request]
          const paid = paidAmong(rows)
          const dropped = paid ? overBudget(rows, paid) : []
          for (const id of dropped) if (id !== request.id) await store.remove(id, w)
          if (dropped.includes(request.id)) return { inserted: false, overBudget: true }
          await store.put(request, w)
          return { inserted: true }
        })
      }),
    trimIncoming: () =>
      holdingPayments(async () => {
        await all()
        return writing(undefined, async (w) => {
          const rows = store.view.get().records
          const paid = paidAmong(rows)
          if (!paid) return false
          for (const id of overBudget(rows, paid)) await store.remove(id, w)
          return true
        })
      }),
    decline: (id) => apply(id, { type: "decline" }),
    cancel: (id, at, w) => apply(id, { type: "cancel", at }, w),
    markReminded: (id, at) => apply(id, { type: "remind", at }),
    markPayerApproved: (id) => apply(id, { type: "payerApproved" }),
    setShortLink: (id, shortLink) => apply(id, { type: "shortLink", shortLink }),
    list: (id) => apply(id, { type: "list" }),
    markPaidOutside: (id, w) => apply(id, { type: "paidOutside" }, w),
    claimPaidAnotherWay: (id, method, at) => apply(id, { type: "claimPaid", method, at }),
    setDepositAddress: (id, sipaAddress) => apply(id, { type: "depositAddress", sipaAddress }),
    remove: store.remove,
  }
}

export const requestKey = (id: string) => metaRequestId(id) ?? id.toLowerCase()

const lower = (value: string | undefined) => value?.toLowerCase()

const paymentKey = (d: SipaEvidence) =>
  `${d.sipaAddress.toLowerCase()}:${lower(d.sweepTxHash) ?? d.inboxIndex ?? ""}`

export const FUNDING_SKEW_MS = 2 * 60_000

export function resolveRequests(
  stored: readonly StoredRequest[],
  payments: RequestPayments,
): PaymentRequest[] {
  const byRequest = new Map<string, Transaction[]>()
  for (const tx of payments.rows) {
    const requestId = (tx as { requestId?: string }).requestId
    if (!requestId || tx.status === "failed") continue
    const id = requestKey(requestId)
    byRequest.set(id, [...(byRequest.get(id) ?? []), tx])
  }
  const paid = new Map<string, string | undefined>()
  for (const request of stored) {
    if (request.status === "paid") {
      paid.set(request.id, request.fulfillmentTxHash)
      continue
    }
    if (request.paidOutside) {
      paid.set(request.id, undefined)
      continue
    }
    const txs = byRequest.get(requestKey(request.id)) ?? []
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

  const addresses = new Set(stored.flatMap((r) => (r.sipaAddress ? [lower(r.sipaAddress)] : [])))
  const deposits = payments.deposits
    .filter((d) => addresses.has(d.sipaAddress.toLowerCase()))
    .flatMap(sipaPayments)
  const receives = new Set(
    payments.rows.flatMap((tx) =>
      tx.action === "receive" && tx.txHash ? [tx.txHash.toLowerCase()] : [],
    ),
  )
  const paidBy = new Map<string, SipaEvidence>()
  const counted = new Set<string>()
  const migratedLinks = new Set<string>()
  for (const r of stored) {
    const hash = lower(r.fulfillmentTxHash) ?? ""
    if (r.status !== "paid" || !r.sipaAddress || receives.has(hash)) continue
    migratedLinks.add(r.id)
    const address = r.sipaAddress.toLowerCase()
    const here = deposits.filter((d) => d.sipaAddress.toLowerCase() === address)
    const payment =
      here.find((d) => lower(d.sweepTxHash) === hash) ??
      here.find((d) => !counted.has(paymentKey(d)))
    if (!payment) continue
    counted.add(paymentKey(payment))
    paidBy.set(r.id, payment)
  }
  const used = new Set(
    [...paid].flatMap(([id, hash]) => (hash && !migratedLinks.has(id) ? [hash.toLowerCase()] : [])),
  )
  const rank = (r: StoredRequest) => (r.status === "cancelled" ? 0 : 1)
  for (const record of deposits) {
    const key = paymentKey(record)
    if (counted.has(key)) continue
    const txHash = record.sweepTxHash
    const address = record.sipaAddress.toLowerCase()
    const consumed = txHash
      ? used.has(txHash.toLowerCase())
      : stored.some((r) => paid.has(r.id) && lower(r.sipaAddress) === address)
    if (consumed) continue
    const token = lower(record.l2Token)
    const fits = stored.filter(
      (r) =>
        !paid.has(r.id) &&
        (!token || !r.tokenAddress || token === lower(r.tokenAddress)) &&
        sipaDepositFulfillsRequest(record, r),
    )
    const fundedAt = record.startTime
    const before =
      fundedAt === undefined ? [] : fits.filter((r) => r.createdAt <= fundedAt + FUNDING_SKEW_MS)
    const request = (before.length ? before : fits).sort(
      (a, b) =>
        rank(b) - rank(a) || (rank(a) ? a.createdAt - b.createdAt : b.createdAt - a.createdAt),
    )[0]
    if (!request) continue
    paid.set(request.id, txHash)
    paidBy.set(request.id, record)
    counted.add(key)
  }

  return stored.map(({ status, ...request }) => {
    if (!paid.has(request.id)) return { ...request, status: status as RequestAction }
    const deposit = paidBy.get(request.id)
    return {
      ...request,
      status: "fulfilled",
      fulfillmentTxHash: paid.get(request.id),
      ...(deposit && {
        paidByDeposit: { sipaAddress: deposit.sipaAddress, inboxIndex: deposit.inboxIndex },
      }),
    }
  })
}

export function receivesForRequest(
  rows: readonly Transaction[],
  requestId: string,
): TokenTransaction[] {
  const id = requestKey(requestId)
  return rows.filter((tx): tx is TokenTransaction => {
    const carried = (tx as TokenTransaction).requestId
    return tx.action === "receive" && !!carried && requestKey(carried) === id
  })
}

export function fulfillingReceive(
  request: Pick<PaymentRequest, "id" | "fulfillmentTxHash">,
  rows: readonly Transaction[],
): TokenTransaction | undefined {
  const hash = lower(request.fulfillmentTxHash)
  if (!hash) return undefined
  const paying = rows.filter(
    (row): row is TokenTransaction => row.action === "receive" && lower(row.txHash) === hash,
  )
  return receivesForRequest(paying, request.id)[0] ?? paying[0]
}

export function payersToApprove(
  requests: readonly PaymentRequest[],
  rows: readonly Transaction[],
): { requestId: string; payer: string }[] {
  return requests.flatMap((request) => {
    if (request.direction !== "outgoing" || request.status !== "fulfilled") return []
    if (request.payerApproved) return []
    const tx = fulfillingReceive(request, rows)
    if (!tx?.senderL2Address || !tx.requestId) return []
    if (requestKey(tx.requestId) !== requestKey(request.id)) return []
    return [{ requestId: request.id, payer: tx.senderL2Address }]
  })
}

export interface PayerApprovalDeps {
  requests: Pick<Requests, "view" | "markPayerApproved">
  rows: ReadonlyStore<readonly Transaction[]>
  approve(l2Address: string): Promise<unknown>
}

export function payerApprovals(deps: PayerApprovalDeps): Task {
  return task("payerApprovals", {
    needs: {},
    on: {
      due: derived(
        [deps.requests.view, deps.rows] as const,
        payersToApprove,
        (a, b) =>
          a.length === b.length &&
          a.every((p, i) => p.requestId === b[i].requestId && p.payer === b[i].payer),
      ),
    },
    every: "once",
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    run: async ({ due }) => {
      for (const { requestId, payer } of due) {
        await deps.approve(payer)
        await deps.requests.markPayerApproved(requestId)
      }
    },
  })
}

export function incomingRequestTrim(requests: Pick<Requests, "trimIncoming">): Task {
  return task("incomingRequestTrim", {
    needs: {},
    after: { historyAtHead: true },
    every: "once",
    backoff: { baseMs: 5_000, maxMs: 60_000 },
    run: async () => {
      if (!(await requests.trimIncoming()))
        throw new WalletError("scan.incomplete", "requests: the history is not at the chain head")
    },
  })
}

export const REMIND_INTERVAL_MS = 12 * 60 * 60 * 1000

export function remindedRecently(remindedAt: number | undefined, now: number): boolean {
  return remindedAt !== undefined && now - remindedAt < REMIND_INTERVAL_MS
}
