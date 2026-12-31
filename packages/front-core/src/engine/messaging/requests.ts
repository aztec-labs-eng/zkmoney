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
  asset: string
  direction: RequestDirection
  status: StoredStatus
  createdAt: number
  note?: string
  kind?: RequestKind
  tokenAddress?: string
  /** Base units, stringified. `"0"` is any amount. */
  amountAtomic: string
  /** The exponent `amountAtomic` was scaled by. */
  tokenDecimals: number
  expiresAt?: number
  networkId?: string
  /** Requester's tag at mint time, preferred when re-minting a share URL. */
  requesterTag?: string
  requesterAddress?: string
  /** Self-broadcast L1 SIPA at mint time. */
  sipaAddress?: string
  sipaPreimage?: SipaLinkPreimage
  /**
   * When the payer was last reminded (epoch ms): by the user on an outgoing request, by its requester
   * on an incoming one.
   */
  remindedAt?: number
  /**
   * An incoming request's newest message, at its sender's time as XMTP gives it, unclamped. A replay
   * of a message already seen is no later, so it records no reminder.
   */
  sentAt?: number
  /** When the requester cancelled it (epoch ms), so a list can let its row go. */
  cancelledAt?: number
  /** The payment's tx hash; unset while a paying send has none yet. Stored only on `paid`. */
  fulfillmentTxHash?: string
  /** A Receive code not handed out yet: kept out of the requests the feed lists. */
  unlisted?: boolean
  /** Its payer was made a full contact. Set once, so a payer deleted since stays deleted. */
  payerApproved?: boolean
  /** The request's short link, once its publish landed; shared in place of the full link. */
  shortLink?: string
  /** A share of one of the account's split bills: the split's index, and the share's place in it. */
  split?: { index: number; share: number }
  /** Paid another way, as its requester confirmed. It reads paid, with no payment to show. */
  paidOutside?: boolean
  /**
   * Its payer said they paid with the requester's pay method `method`, at `at`. It stays unpaid
   * until its requester confirms the payment arrived.
   */
  claimedPaid?: { method: number; at: number }
  /** An incoming request for this account's share of someone's split bill. */
  splitShare?: boolean
}

/** A request as screens read it: its status with the payment folded in. */
export interface PaymentRequest extends Omit<StoredRequest, "status"> {
  status: RequestStatus
  /**
   * The deposit payment a fulfilled request counts: its address, and its sweep's inbox index when
   * it has one. Activity and the CSV export show the request in its place.
   */
  paidByDeposit?: { sipaAddress: string; inboxIndex?: string }
  /** A split share that names a contact, which another account paid. */
  paidByOther?: true
}

export interface Requests {
  /** Every saved request with its status as the chain has it, oldest first. */
  readonly view: ReadonlyStore<readonly PaymentRequest[]>
  /** The saved requests and their payments loaded: until then a status may be wrong. */
  readonly loaded: ReadonlyStore<boolean>
  /** The first read of the saved requests and of their payments finished, even if one failed. */
  readonly settled: ReadonlyStore<boolean>
  readonly ready: Promise<void>
  /** `view` once loaded; rejects when a read failed. */
  all(): Promise<readonly PaymentRequest[]>
  get(id: string, w?: Write): Promise<StoredRequest | undefined>
  /** Every write resolves once saved; with `w`, it joins that transaction. */
  add(request: StoredRequest, w?: Write): Promise<void>
  /** `inserted: false` when a row with the id exists: a re-delivered request is a no-op. */
  addIfAbsent(request: StoredRequest, w?: Write): Promise<{ inserted: boolean }>
  /**
   * Saves a received request. Once the history is at the chain head, it keeps the unpaid incoming
   * requests within `INCOMING_REQUEST_BUDGETS` and drops the rest, as `overBudget` picks them.
   * `inserted: false` when a row with the id exists, and with `overBudget` when the request itself
   * does not fit.
   */
  addIncoming(request: StoredRequest): Promise<{ inserted: boolean; overBudget?: true }>
  /**
   * Drops the unpaid incoming requests past the budgets. False, dropping nothing, until the history
   * is at the chain head; rejects when the payments can't be read.
   */
  trimIncoming(): Promise<boolean>
  decline(id: string): Promise<{ applied: boolean }>
  /** Stamped `at` (epoch ms); with `w`, it joins that transaction. */
  cancel(id: string, at: number, w?: Write): Promise<{ applied: boolean }>
  /** Its requester cancelled the incoming request. */
  markCancelReceived(id: string): Promise<{ applied: boolean }>
  markReminded(id: string, at: number): Promise<{ applied: boolean }>
  /** Its requester, `from`, sent the incoming request again at `sentAt`, as a reminder. */
  markReminderReceived(id: string, reminder: ReminderReceived): Promise<{ applied: boolean }>
  markPayerApproved(id: string): Promise<{ applied: boolean }>
  setShortLink(id: string, shortLink: string): Promise<{ applied: boolean }>
  /** Lists a Receive code's request once it is handed out. */
  list(id: string): Promise<{ applied: boolean }>
  /** The requester confirmed a split share was paid another way. */
  /** With `w`, it joins that transaction. */
  markPaidOutside(id: string, w?: Write): Promise<{ applied: boolean }>
  /**
   * An outgoing request's payer said they paid with pay method `method`: recorded once. It reads
   * paid only once its requester confirms it.
   */
  claimPaidAnotherWay(id: string, method: number, at: number): Promise<{ applied: boolean }>
  /** A split share's payer was shown `sipaAddress`: a deposit there pays the share. */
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
  /** When the payment was funded: chain time, or when this device first saw it, never before. */
  Partial<Pick<SipaDeposit, "startTime">> & {
    /** The L2 token a past sweep credited, the units of its `netAmount`. */
    l2Token?: string
  }

/**
 * Each claimed sweep at a deposit address is one payment, split from its record as Activity splits
 * it (`sipaCredits`); an address funded again keeps its past ones.
 */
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

/** What pays a request: the activity rows and the SIPA deposits. */
export interface RequestPayments {
  rows: readonly Transaction[]
  deposits: readonly SipaEvidence[]
}

export interface RequestsDeps {
  /** The account's database. */
  db: Database
  /** `loaded` once every payment source loaded; `failed` when one could not be read. */
  payments: ReadonlyStore<RequestPayments & { loaded: boolean; failed: boolean }>
  /** The page's database, which holds the ids of older builds' Receive codes minted without an amount. */
  legacy?: Pick<Reads, "get">
  /**
   * The boot's milestones. Until the history reaches the chain head, a request this account paid may
   * read unpaid, so the budgets drop nothing. A rotated wallet's previous account is read after
   * that, so a request paid from it can still read unpaid and fall to the budgets.
   */
  milestones: Pick<Milestones, "reached">
}

/** A request its sender sent again: who sent it, at their time, and the device's time now. */
export interface ReminderReceived {
  from: string
  sentAt: number
  now: number
}

/** What the user, or the payer, does to a request. */
export type RequestEvent =
  | { type: "decline" }
  | { type: "cancel"; at: number }
  | { type: "cancelReceived" }
  | { type: "remind"; at: number }
  | ({ type: "reminderReceived" } & ReminderReceived)
  | { type: "payerApproved" }
  | { type: "shortLink"; shortLink: string }
  | { type: "list" }
  | { type: "paidOutside" }
  | { type: "claimPaid"; method: number; at: number }
  | { type: "depositAddress"; sipaAddress: string }

/**
 * The one place a stored request changes; `undefined` leaves it as it is. A short link is recorded
 * whatever the request reads. A paid request only records its payer's approval, once. Otherwise only
 * a request that reads pending moves: a declined or cancelled one stays so. Only its requester's
 * cancel closes an incoming request. Only an outgoing request is reminded, and only an incoming one
 * receives a reminder, from its requester, sent after the request and any earlier reminder. A
 * reminder's time is never later than the device's. Only an outgoing request the feed lists is
 * marked paid another way or claimed so, once: a Receive code minted without an amount is kept out
 * of it, so nobody would see the claim. A claim is only recorded until its requester confirms it,
 * on a plain request as on a split share. Only an outgoing split share is given the deposit
 * address its payer was shown. A declined incoming request keeps only what dedupes its
 * re-delivery.
 */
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
    case "cancelReceived":
      return row.direction === "incoming" ? { ...row, status: "cancelled" } : undefined
    case "remind":
      return row.direction === "outgoing" ? { ...row, remindedAt: event.at } : undefined
    case "reminderReceived": {
      const at = Math.min(event.sentAt, event.now)
      // A row saved without its message's time compares the device's times.
      const later =
        row.sentAt === undefined
          ? at > (row.remindedAt ?? row.createdAt)
          : event.sentAt > row.sentAt
      return row.direction === "incoming" && lower(row.contactTag) === lower(event.from) && later
        ? { ...row, remindedAt: at, sentAt: event.sentAt }
        : undefined
    }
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
  /** Saved rows with their status as `paid` reads it, oldest first. */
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
  /** Keeps the payments read while `fn` runs, so a write inside it sees every committed payment. */
  const holdingPayments = async <T>(fn: () => Promise<T>): Promise<T> => {
    const off = payments.subscribe(() => {})
    try {
      return await fn()
    } finally {
      off()
    }
  }
  /**
   * The ids among `rows` a payment fulfilled, by the payments as they are now. Undefined until the
   * history is read to the chain head, when a paid request may still read unpaid, and while the
   * payments are not read.
   */
  const paidAmong = (rows: readonly StoredRequest[]) => {
    const paid = payments.get()
    return milestones.reached("historyAtHead") && paid.loaded && !paid.failed
      ? new Set(resolve(rows, paid).flatMap((r) => (r.status === "fulfilled" ? [r.id] : [])))
      : undefined
  }
  const apply = async (id: string, event: RequestEvent, w?: Write) => {
    // The chain's word comes from the loaded view; the user's from the saved row.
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
        // A payments read that fails keeps the request and drops nothing.
        await bestEffort("storage.unavailable", all())
        return writing(undefined, async (w) => {
          if (await store.get(request.id, w)) return { inserted: false }
          // Every row held now is judged by every payment committed before this write.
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
    markCancelReceived: (id) => apply(id, { type: "cancelReceived" }),
    markReminderReceived: (id, reminder) => apply(id, { type: "reminderReceived", ...reminder }),
    markPayerApproved: (id) => apply(id, { type: "payerApproved" }),
    setShortLink: (id, shortLink) => apply(id, { type: "shortLink", shortLink }),
    list: (id) => apply(id, { type: "list" }),
    markPaidOutside: (id, w) => apply(id, { type: "paidOutside" }, w),
    claimPaidAnotherWay: (id, method, at) => apply(id, { type: "claimPaid", method, at }),
    setDepositAddress: (id, sipaAddress) => apply(id, { type: "depositAddress", sipaAddress }),
    remove: store.remove,
  }
}

/**
 * A request id as the joins compare it: the form a send's `Transfer.meta` carries back, so a stored
 * id of any spelling meets the payment an installation read from the chain. An id the meta cannot
 * carry compares in lowercase.
 */
export const requestKey = (id: string) => metaRequestId(id) ?? id.toLowerCase()

const lower = (value: string | undefined) => value?.toLowerCase()

/**
 * A deposit payment's identity: its address and its sweep's hash, else its inbox index. One
 * transaction can sweep several addresses, so its hash alone names no one payment.
 */
const paymentKey = (d: SipaEvidence) =>
  `${d.sipaAddress.toLowerCase()}:${lower(d.sweepTxHash) ?? d.inboxIndex ?? ""}`

/**
 * The clock skew a deposit's funding time, chain time, tolerates against a request's `createdAt`,
 * the device's time at mint.
 */
export const FUNDING_SKEW_MS = 2 * 60_000

/**
 * Each request with its status as the chain has it, whatever the user did to it since. A migrated
 * `paid` request is paid. An incoming request is paid while a send carrying its id in
 * `Transfer.meta` has not failed. An outgoing one is paid by a receive carrying its id that covers
 * the token and amount, from its contact when it names one. A split share its contact has not paid
 * takes that receive from anyone, as whoever holds the split's link can pay it. A claimed deposit
 * to a request link's address pays one request there: the oldest live one, else the newest
 * cancelled one, and no request whose payment another already counts. Each address's deposit is a
 * payment of its own, even when one transaction swept several addresses. An edit mints another
 * request at the same address and cancels the one it replaces, which a paid request refuses, so two
 * live requests there mean the older was paid first. A request minted after the deposit was funded
 * takes it only when none minted before can. A request a deposit pays names that payment.
 */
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
  const paidByOther = new Set<string>()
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
    const receives = txs.filter(
      (tx): tx is TokenTransaction =>
        tx.action === "receive" &&
        !!tx.txHash &&
        fulfillmentSatisfiesRequest(request, tx as TokenTransaction),
    )
    const own = receives.find((tx) => !tag || tag === lower(tx.from))
    const receive = own ?? (request.split && receives[0])
    if (!receive) continue
    paid.set(request.id, receive.txHash)
    if (!own) paidByOther.add(request.id)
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
  /** The deposit payments a request counts, by `paymentKey`. */
  const counted = new Set<string>()
  /** The migrated paid links: each counts a payment at its own address, never one elsewhere. */
  const migratedLinks = new Set<string>()
  // A migrated paid link counts the payment at its address that its hash names, else the earliest
  // payment there that no other counts, unless an L2 receive carries its hash.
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
  // Any other payment's hash: a deposit swept in that transaction is that payment.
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
      ...(paidByOther.has(request.id) && { paidByOther: true as const }),
      ...(deposit && {
        paidByDeposit: { sipaAddress: deposit.sipaAddress, inboxIndex: deposit.inboxIndex },
      }),
    }
  })
}

/** The receives whose `Transfer.meta` named this request. */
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

/**
 * The receive that paid a fulfilled request, when one did: of a transaction's receives, the one
 * carrying the request's id.
 */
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

/**
 * The payer of each outgoing request whose approval is not yet recorded: the sender of the receive
 * that paid it. Paying a request is how a requester approves who answered.
 */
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
  /** Makes the payer a full contact when the wallet added it; resolves once saved. */
  approve(l2Address: string): Promise<unknown>
}

/**
 * Approves the payer of each request `payersToApprove` names, then records it on the request, on
 * each change of what it reads. A failed approval runs again after 1 s, doubling to a minute.
 */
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

/**
 * Once a session, drops the unpaid incoming requests past the budgets: those saved before the
 * history reached the chain head, and older builds'. It fails until then, and backs off.
 */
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

/** A reminder blocks the next one for this long. */
export const REMIND_INTERVAL_MS = 12 * 60 * 60 * 1000

export function remindedRecently(remindedAt: number | undefined, now: number): boolean {
  return remindedAt !== undefined && now - remindedAt < REMIND_INTERVAL_MS
}
