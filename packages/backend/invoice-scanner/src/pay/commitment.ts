/**
 * The commitment a payment is built on:
 *
 *   payee      = H("eip/payee", domain)
 *   invoice    = H("eip/invoice", ref, amount, currency)
 *   commitment = H("eip/commit", payee, invoice, salt)
 *
 * `domain` reaches this file only through `AlignedInvoice`, so an unverified or unaligned sender has
 * no route to a commitment at all.
 *
 * The amount is hashed together with an evidence field, and that field is what separates a figure a
 * classifier read out of a body from one a proof binds. The three values are disjoint: `none`
 * commits no number, `parsed` commits one the payer asserts, `proven` commits one a circuit binds.
 * A parsed amount therefore hashes to a different commitment than the same digits proven, and no
 * reader can mistake one for the other.
 */

import type { ParsedAmount, ProvenAmount } from "../mailCore.js"
import { assertCurrency, assertExactDecimal } from "../store/exactDecimal.js"
import { requireAlignedInvoice, type AlignedInvoice } from "./aligned.js"
import {
  domainSeparator,
  fromFieldHex,
  packStringBound,
  poseidon2,
  randomSalt,
  toFieldHex,
  type FieldHex,
} from "./fields.js"

/**
 * Byte bounds pinned to the circuits. Widening one changes every hash under it, so a change here is
 * a migration, not a tweak. 64 matches the length the shipped claim path already packs an email at.
 */
export const PAYEE_MAX_LEN = 64
export const REFERENCE_MAX_LEN = 64
/** 18 integer digits, a point, 8 decimals — the widest the store's exact-decimal guard admits. */
export const AMOUNT_MAX_LEN = 31
export const CURRENCY_MAX_LEN = 3

const SEP_PAYEE = domainSeparator("eip/payee")
const SEP_INVOICE = domainSeparator("eip/invoice")
const SEP_COMMIT = domainSeparator("eip/commit")

export const AMOUNT_EVIDENCE = { none: 0, parsed: 1, proven: 2 } as const

/** What stands behind the committed figure. Hashed, so it cannot be relabelled after the fact. */
export type AmountEvidence = keyof typeof AMOUNT_EVIDENCE

/** `value` and `currency` are null exactly when the evidence is `none`. */
export type CommittedAmount =
  | { evidence: "none"; value: null; currency: null }
  | { evidence: "parsed" | "proven"; value: string; currency: string }

/** Commits no figure: the chain states the invoice and nothing about its total. */
export function noAmount(): CommittedAmount {
  return { evidence: "none", value: null, currency: null }
}

/** A figure the classifier read. Payable, and permanently marked as the payer's assertion. */
export function parsedAmount(amount: ParsedAmount): CommittedAmount {
  return {
    evidence: "parsed",
    value: assertExactDecimal(amount.value, "parsed amount"),
    currency: assertCurrency(amount.currency, "parsed currency"),
  }
}

/** A figure a proof binds. Only the prover service builds one of these. */
export function provenAmount(amount: ProvenAmount): CommittedAmount {
  return {
    evidence: "proven",
    value: assertExactDecimal(amount.value, "proven amount"),
    currency: assertCurrency(amount.currency, "proven currency"),
  }
}

/** Everything hashed, kept beside the digest so any lane recomputes rather than trusts. */
export interface CommitmentPreimage {
  /** The From domain of an aligned invoice. */
  payeeDomain: string
  /** Null when the invoice carried none; an empty reference is the same as none. */
  reference: string | null
  amount: CommittedAmount
}

export interface PaymentCommitment {
  payee: FieldHex
  invoice: FieldHex
  commitment: FieldHex
  /** The third preimage input, held here so a commitment is verifiable on its own. */
  salt: FieldHex
  preimage: CommitmentPreimage
}

function normaliseReference(reference: string | null): string | null {
  const trimmed = reference?.trim() ?? ""
  return trimmed.length > 0 ? trimmed : null
}

export function payeeField(payeeDomain: string): bigint {
  return poseidon2([SEP_PAYEE, ...packStringBound(payeeDomain, PAYEE_MAX_LEN, "payee domain")])
}

/**
 * A presence flag rides ahead of the reference and the evidence field ahead of the amount, so an
 * absent value and a value that packs to zeroes are different invoices.
 */
export function invoiceField(preimage: CommitmentPreimage): bigint {
  const reference = normaliseReference(preimage.reference)
  const { evidence, value, currency } = preimage.amount
  return poseidon2([
    SEP_INVOICE,
    reference === null ? 0n : 1n,
    ...packStringBound(reference ?? "", REFERENCE_MAX_LEN, "invoice reference"),
    BigInt(AMOUNT_EVIDENCE[evidence]),
    ...packStringBound(value ?? "", AMOUNT_MAX_LEN, "invoice amount"),
    ...packStringBound(currency ?? "", CURRENCY_MAX_LEN, "invoice currency"),
  ])
}

function commitmentField(payee: bigint, invoice: bigint, salt: bigint): bigint {
  return poseidon2([SEP_COMMIT, payee, invoice, salt])
}

function fromPreimage(preimage: CommitmentPreimage, salt: FieldHex): PaymentCommitment {
  const payee = payeeField(preimage.payeeDomain)
  const invoice = invoiceField(preimage)
  return {
    payee: toFieldHex(payee),
    invoice: toFieldHex(invoice),
    commitment: toFieldHex(commitmentField(payee, invoice, fromFieldHex(salt))),
    salt,
    preimage,
  }
}

/** The only entry point that takes an invoice, and it takes an aligned one. */
export function buildCommitment(
  invoice: AlignedInvoice,
  amount: CommittedAmount,
  salt: FieldHex = randomSalt(),
): PaymentCommitment {
  // The type is the gate. This is the same gate for a caller that has no types.
  requireAlignedInvoice(invoice)
  if (amount.evidence !== "none") {
    assertExactDecimal(amount.value, "committed amount")
    assertCurrency(amount.currency, "committed currency")
  }
  return fromPreimage(
    {
      payeeDomain: invoice.extraction.payeeDomain,
      reference: normaliseReference(invoice.extraction.reference),
      amount,
    },
    salt,
  )
}

/** Recomputes from what the commitment carries. False means the record was edited under the hash. */
export function verifyCommitment(candidate: PaymentCommitment): boolean {
  const recomputed = fromPreimage(candidate.preimage, candidate.salt)
  return (
    recomputed.payee === candidate.payee &&
    recomputed.invoice === candidate.invoice &&
    recomputed.commitment === candidate.commitment
  )
}
