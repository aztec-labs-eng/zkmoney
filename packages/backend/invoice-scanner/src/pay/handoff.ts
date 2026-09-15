/**
 * The handoff: what the payer's WALLET needs to pay an invoice escrow, held here because a link
 * cannot carry it.
 *
 * On this path the service signs nothing and holds no funds. It holds the two proofs the page made,
 * the terms the escrow's address commits to, and the deposit instruction — and hands back a
 * reference plus a capability token. The wallet reads the record, supplies its OWN payer address,
 * derives the escrow itself and sends the one transaction. The terms therefore carry no `payer`:
 * the whole point is that this service does not know it and must not choose it.
 *
 * In memory, like the claim trail: a record points at an escrow nobody has funded yet, so a restart
 * costs a re-mint and never money. Records expire, and the store is capped, because an unbounded map
 * of proofs is a memory leak with a hundred kilobytes a row.
 */

import { randomBytes, timingSafeEqual } from "node:crypto"

import type { InvoiceWitness } from "./invoiceDeposit.js"
import type { InvoiceTermsInput, PayoutProofBody } from "./invoiceEscrowPay.js"
import type { DepositInstruction } from "./payout.js"

/** Long enough for a payer to read a confirmation and sign; short enough not to be storage. */
const TTL_SECONDS = 30 * 60

/** The ceiling on live handoffs. Oldest out first. */
const MAX_RECORDS = 200

/** 24 bytes: past guessing, and base64url so it survives a URL fragment unescaped. */
const secret = (): string => randomBytes(24).toString("base64url")

/** `InvoiceTerms` as the wallet reads them back: no payer, every field a string. */
export interface HandoffTerms {
  token: string
  payeeDomainHash: string
  ibanHash: string
  /** Decimal strings: JSON has no bigint, and these overflow a number. */
  invoiceMinor: string
  currency: string
  intentId: string
  funded: string
  swapFactory: string
  relayerTip: string
  dkimKeyHash: string
  bridgeKeyHash: string
}

/** `deposit_with_invoice`'s invoice arguments, as the wallet passes them on. */
export interface HandoffInvoice {
  now: number
  leafCount: number
  /** Set for the PDF path, which verifies page roots. */
  pageRootCount?: number
  dkim: string[]
  candidates: string[]
  capsules: { slot: number; fields: string[] }[]
  dkimKeyHash: string
}

/** What the wallet shows the payer. Display only: nothing here is checked against anything. */
export interface HandoffShow {
  payeeDomain: string
  /** An IBAN, or `number/sort code`, as the supplier's bank statement will show it. */
  account: string
  invoiced: { value: string; currency: string }
}

/** The transaction the wallet sent, once it says so. */
export interface HandoffSent {
  txHash: string
  escrowAddress: string
  at: number
}

export interface HandoffRecord {
  handoffId: string
  /** The capability. Held apart from the id so a leaked reference alone buys nothing. */
  token: string
  tenantId: string
  intentId: string
  transferId: string
  messageId: string
  terms: HandoffTerms
  invoice: HandoffInvoice
  payout: PayoutProofBody
  deposit: DepositInstruction
  show: HandoffShow
  createdAt: number
  sent: HandoffSent | null
}

/** Everything a handoff is minted from. The id, the token and the clock are the store's. */
export type HandoffDraft = Omit<HandoffRecord, "handoffId" | "token" | "createdAt" | "sent">

export interface HandoffStore {
  mint(draft: HandoffDraft): HandoffRecord
  /** The record, token unchecked — the router does the comparison. Expired reads as absent. */
  get(handoffId: string): HandoffRecord | null
  /** Records the transaction the wallet sent. Null when the handoff is gone. */
  markSent(handoffId: string, sent: { txHash: string; escrowAddress: string }): HandoffRecord | null
}

/** The terms a link carries: the payer is the wallet's to supply, so it is not in here. */
export function handoffTerms(terms: Omit<InvoiceTermsInput, "payer">): HandoffTerms {
  return {
    token: terms.token,
    payeeDomainHash: terms.payeeDomainHash,
    ibanHash: terms.ibanHash,
    invoiceMinor: terms.invoiceMinor.toString(),
    currency: terms.currency.toString(),
    intentId: terms.intentId,
    funded: terms.funded.toString(),
    swapFactory: terms.swapFactory,
    relayerTip: terms.relayerTip.toString(),
    dkimKeyHash: terms.dkimKeyHash.toString(),
    bridgeKeyHash: terms.bridgeKeyHash.toString(),
  }
}

/** The rebuilt witness as the wallet passes it to the escrow. Capsules verbatim. */
export function handoffInvoice(witness: InvoiceWitness & { pageRootCount?: number }): HandoffInvoice {
  return {
    now: witness.now,
    leafCount: witness.leafCount,
    ...(witness.pageRootCount !== undefined ? { pageRootCount: witness.pageRootCount } : {}),
    dkim: witness.dkim,
    candidates: witness.candidates,
    capsules: witness.capsules,
    dkimKeyHash: witness.dkimKeyHash.toString(),
  }
}

/** Constant-time, and false rather than a throw for anything that is not the token's shape. */
export function handoffTokenMatches(presented: string, expected: string): boolean {
  if (typeof presented !== "string" || presented.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(presented, "utf8"), Buffer.from(expected, "utf8"))
}

export function createHandoffStore(options: { now?: () => number } = {}): HandoffStore {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000))
  const records = new Map<string, HandoffRecord>()

  /** Map iteration is insertion order, and a re-set keeps a record's place, so the first is oldest. */
  const sweep = () => {
    const cutoff = now() - TTL_SECONDS
    for (const [id, record] of records) {
      if (record.createdAt <= cutoff) records.delete(id)
    }
    while (records.size > MAX_RECORDS) {
      const oldest = records.keys().next()
      if (oldest.done) break
      records.delete(oldest.value)
    }
  }

  return {
    mint(draft) {
      sweep()
      const record: HandoffRecord = {
        ...draft,
        handoffId: secret(),
        token: secret(),
        createdAt: now(),
        sent: null,
      }
      records.set(record.handoffId, record)
      sweep()
      return record
    },
    get(handoffId) {
      sweep()
      return records.get(handoffId) ?? null
    },
    markSent(handoffId, sent) {
      sweep()
      const record = records.get(handoffId)
      if (!record) return null
      const updated: HandoffRecord = { ...record, sent: { ...sent, at: now() } }
      records.set(handoffId, updated)
      return updated
    },
  }
}
