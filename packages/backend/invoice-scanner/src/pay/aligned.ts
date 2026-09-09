/**
 * The gate between a scanned message and a payable one.
 *
 * DKIM signs `d=`, which for invoice mail is usually the sending platform. Binding a payment to
 * `d=` would let any customer of that platform claim any other customer's invoice, so the payee is
 * the From domain and it is only the sender's word once `d=` is aligned with it. An unaligned pass
 * is evidence about a mail platform, not about a supplier.
 *
 * `AlignedInvoice` carries a brand no other module can name, so the only way to hold one is to have
 * passed it through here. Every hash in this lane takes one, which is what makes "you cannot commit
 * to an unverified invoice" a compile error rather than a review note.
 */

import type { DkimVerdict, ScannedInvoice } from "../mailCore.js"

declare const alignedBrand: unique symbol

/** A signature that verified AND whose signing domain aligns with From. */
export type AlignedDkim = Extract<DkimVerdict, { status: "pass" }> & { aligned: true }

export type AlignedInvoice = Omit<ScannedInvoice, "dkim"> & {
  readonly dkim: AlignedDkim
  readonly [alignedBrand]: true
}

export class UnalignedInvoiceError extends Error {
  constructor(readonly gmailMessageId: string, reason: string) {
    super(`invoice ${gmailMessageId} cannot be committed to: ${reason}`)
    this.name = "UnalignedInvoiceError"
  }
}

function reject(invoice: ScannedInvoice): string | null {
  const { dkim } = invoice
  if (dkim.status !== "pass") return `DKIM ${dkim.status}`
  if (!dkim.aligned) return `DKIM passed on ${dkim.signingDomain}, unaligned with the From domain`
  if (!invoice.extraction.payeeDomain) return "no payee domain"
  return null
}

export function isAligned(invoice: ScannedInvoice): boolean {
  return reject(invoice) === null
}

/** Null rather than a throw, for the digest path that lists payable and unpayable rows side by side. */
export function alignedInvoice(invoice: ScannedInvoice): AlignedInvoice | null {
  return reject(invoice) === null ? (invoice as AlignedInvoice) : null
}

export function requireAlignedInvoice(invoice: ScannedInvoice): AlignedInvoice {
  const reason = reject(invoice)
  if (reason !== null) throw new UnalignedInvoiceError(invoice.gmailMessageId, reason)
  return invoice as AlignedInvoice
}
