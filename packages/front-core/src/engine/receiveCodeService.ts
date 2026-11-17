/**
 * Receive's live code: one minted request per address, kept until it is paid. The address comes
 * ready from the deposit pool; with none ready the code carries no address until one is.
 */
import type { Address } from "viem"
import type { MintedRequestLink } from "../core/paymentRequest/requestLinkMint"
import { payerForPaidLink } from "./activityFeed"
import type { ContactRow } from "./contacts"
import { loadRecords } from "./persistentStore"
import type { ReceiveCode, ReceiveCodes } from "./receiveCodes"
import { receivesForRequest, type Requests } from "./requests"
import type { SipaDeposits } from "./sipaDeposits"
import type { Transfers } from "./transfers"

const DAY_MS = 86_400_000

/** Oldest published address the code shows: the relayer stops waiting on an unfunded one soon after. */
export const CODE_ADDRESS_MAX_AGE_MS = 2 * DAY_MS

/** A request expires; the code is minted anew before the payer could find it expired. */
export const CODE_LIFETIME_MS = 7 * DAY_MS

export interface ReadyAddress {
  address: Address
  /** Chain epoch day it was derived on. */
  day: number
}

export interface CodeForm {
  amountInput: string
  noteInput: string
}

export interface CodeDeps {
  codes: ReceiveCodes
  /** The code's id: `<networkId>.<tag>`. */
  id: string
  /** The account's L2 address now; a code pinned to another one is replaced. */
  requester?: string
  readyAddress(): Promise<ReadyAddress | null>
  /** Mints and stores the request for the code. */
  mint(
    args: CodeForm & { sipaAddress?: Address; durationMs: number; now: number },
  ): Promise<MintedRequestLink>
  cancel(requestId: string): Promise<unknown>
  /** The code's request is fulfilled or its address took a deposit. */
  paid(code: ReceiveCode): Promise<boolean>
}

export interface CodePayment {
  amount: number
  via: "private" | "ethereum"
  /** Who paid; an Ethereum payment names nobody. */
  payer?: string
  /** The payer is a full contact. */
  added?: boolean
  /** The paid code held an address, so the next one holds a new one. */
  hadAddress: boolean
}

/** A payment as saved: `added` is read from the payer's contact as it changes. */
export type PaidCode = Omit<CodePayment, "added"> & { payerId?: string }

/** Receive's code over the account's codes, each change committed before it returns. */
export interface ReceiveCodeService {
  /** The code Receive opens on: an amount or note from an earlier visit is cleared, the address kept. */
  open(now: number): Promise<ReceiveCode>
  /**
   * The code to show: the stored one while it is good, else a new one with the same amount and note.
   * A code without an address takes one as soon as one is ready.
   */
  current(now: number): Promise<ReceiveCode>
  /** Puts an amount and note on the code, keeping its address while it is still the account's. */
  setAmount(form: CodeForm, now: number): Promise<ReceiveCode>
  /** Drops the code's amount and note, keeping its address; the code it replaces leaves the requests list. */
  clear(now: number): Promise<ReceiveCode>
  /** After a payment: the paid code's address is spent, so the next code takes a new one and no amount. */
  next(paid: ReceiveCode, now: number): Promise<ReceiveCode>
}

export const receiveCodeId = (networkId: string, tag: string) => `${networkId}.${tag}`

/**
 * Minted for another L2 address than the account's now: a backup passkey moves the account to a new
 * one, payers refuse a code pinned to the old, and its deposit address pays the old account. A code
 * that records no requester may carry no pin, so it counts as well.
 */
function mintedForOtherAccount(code: ReceiveCode, requester?: string): boolean {
  return !!requester && code.requester?.toLowerCase() !== requester.toLowerCase()
}

/** Expired, its address is too old to be swept, or minted for another account. */
export function codeIsStale(code: ReceiveCode, now: number, requester?: string): boolean {
  if (code.expiresAt <= now || mintedForOtherAccount(code, requester)) return true
  return code.day !== undefined && code.day <= (now - CODE_ADDRESS_MAX_AGE_MS) / DAY_MS
}

const BLANK_FORM: CodeForm = { amountInput: "", noteInput: "" }

const formOf = (code: ReceiveCode | null): CodeForm => ({
  amountInput: code && code.amount > 0 ? String(code.amount) : "",
  noteInput: code?.note ?? "",
})

export function createReceiveCodeService(deps: CodeDeps): ReceiveCodeService {
  /**
   * Mints the code anew. An unpaid code it replaces is cancelled, so it leaves the requests list; a
   * paid one stays for its fulfillment.
   */
  async function replace(
    previous: ReceiveCode | null,
    next: { ready: ReadyAddress | null; form: CodeForm; previousPaid?: boolean },
    now: number,
  ): Promise<ReceiveCode> {
    const minted = await deps.mint({
      ...next.form,
      sipaAddress: next.ready?.address,
      durationMs: CODE_LIFETIME_MS,
      now,
    })
    const code: ReceiveCode = {
      requestId: minted.row.id,
      url: minted.url,
      amount: minted.row.amount,
      note: minted.note,
      address: next.ready?.address,
      day: next.ready?.day,
      expiresAt: minted.row.expiresAt ?? now + CODE_LIFETIME_MS,
      requester: minted.row.requesterAddress,
    }
    await deps.codes.put(deps.id, code)
    if (previous && !next.previousPaid) await deps.cancel(previous.requestId)
    return code
  }

  async function current(now: number): Promise<ReceiveCode> {
    const code = await deps.codes.get(deps.id)
    // Paid while Receive was closed: its address is spent.
    if (code && (await deps.paid(code))) return next(code, now)
    const good = code && !codeIsStale(code, now, deps.requester) ? code : null
    if (good?.address) return good
    const ready = await deps.readyAddress()
    if (good && !ready) return good
    return replace(code, { ready, form: formOf(code) }, now)
  }

  async function open(now: number): Promise<ReceiveCode> {
    const code = await deps.codes.get(deps.id)
    if (!code || (code.amount === 0 && !code.note) || codeIsStale(code, now, deps.requester))
      return current(now)
    if (await deps.paid(code)) return next(code, now)
    return setAmount(BLANK_FORM, now)
  }

  async function setAmount(form: CodeForm, now: number): Promise<ReceiveCode> {
    const code = await deps.codes.get(deps.id)
    const ready =
      code?.address && code.day !== undefined && !mintedForOtherAccount(code, deps.requester)
        ? { address: code.address, day: code.day }
        : await deps.readyAddress()
    return replace(code, { ready, form }, now)
  }

  async function next(paid: ReceiveCode, now: number): Promise<ReceiveCode> {
    const ready = await deps.readyAddress()
    return replace(paid, { ready, form: BLANK_FORM, previousPaid: true }, now)
  }

  return { open, current, setAmount, clear: (now) => setAmount(BLANK_FORM, now), next }
}

/**
 * Calls `onPaid` once, when the code's request reads paid: by a receive carrying its id, else by a
 * deposit to its address. A failed read leaves it to the next update. Returns the stop.
 */
export function watchRequestPayment(
  code: ReceiveCode,
  deps: {
    session: {
      requests: Pick<Requests, "view">
      transfers: Pick<Transfers, "where">
      sipaDeposits: Pick<SipaDeposits, "get">
    }
    contacts: () => readonly ContactRow[]
    onPaid: (found: Omit<PaidCode, "hadAddress">) => void
  },
): () => void {
  const { requests, transfers, sipaDeposits } = deps.session
  /** What a claimed deposit to the code's address credited; the request's own amount without one. */
  const sweptAmount = async (requested: number) => {
    if (!code.address) return requested
    const credited = Number((await sipaDeposits.get(code.address))?.amount)
    return credited > 0 ? credited : requested
  }
  let done = false
  // One read at a time; a failed one lets the next update try again.
  let reading = false
  const check = async () => {
    const row = requests.view.get().find((r) => r.id === code.requestId)
    if (done || reading || row?.status !== "fulfilled") return
    reading = true
    try {
      const hash = row.fulfillmentTxHash?.toLowerCase()
      const paying = await loadRecords(transfers.where("request", code.requestId.toLowerCase()))
      const receives = receivesForRequest(paying, code.requestId)
      const tx = receives.find((r) => r.txHash?.toLowerCase() === hash)
      if (!tx) {
        const amount = await sweptAmount(row.amount)
        if (done) return
        done = true
        return deps.onPaid({ via: "ethereum", amount })
      }
      if (done) return
      done = true
      const payer = payerForPaidLink(row, receives, deps.contacts())
      deps.onPaid({
        via: "private",
        amount: tx.token.amount * (tx.token.price || 1),
        payer: payer?.displayName,
        payerId: payer?.contact?.id,
      })
    } finally {
      reading = false
    }
  }
  const onChange = () =>
    void check().catch((err) => console.warn("[receive] payment read failed:", err))
  onChange()
  const unsubscribe = requests.view.subscribe(onChange)
  return () => {
    done = true
    unsubscribe()
  }
}
