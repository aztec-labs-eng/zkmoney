// The commitment from docs/proposals/email-invoice-payments.md, over Poseidon2 on BN254 so the
// claim circuit can open it.

import { assertField, hashFields, packStringToFields, tag } from "./fields"
import type { InvoiceTerms } from "./types"

/** Bounds are circuit shape, not taste: each fixes a field count the proof commits to. */
export const PAYEE_MAX_LEN = 64
export const INVOICE_REF_MAX_LEN = 64
export const CURRENCY_MAX_LEN = 8

const TAG_PAYEE = tag("eip/payee")
const TAG_INVOICE = tag("eip/invoice")
const TAG_COMMIT = tag("eip/commit")

export type InvoiceCommitmentInput = InvoiceTerms & { salt: bigint }

/**
 * The payee identifier a claim proof must reproduce from the `From:` header it verifies.
 *
 * The domain rather than the mailbox, because whoever sent the invoice may have left the company
 * before it is paid. For a freemail sender the caller passes the full address instead, since a
 * bare freemail domain is claimable by every customer of that provider. `checkAlignment` decides
 * which, and `buildPaymentIntent` applies it.
 */
export function buildPayeeHash(fromDomain: string): bigint {
  const payee = normalizePayee(fromDomain)
  return hashFields([TAG_PAYEE, ...packStringToFields(payee, PAYEE_MAX_LEN)])
}

/**
 * The invoice identity. `amount` binds in the invoice's own currency rather than in token units,
 * because settlement runs through an exact-output swap and an invoice part-settled by slippage is
 * an unpaid invoice.
 */
export function buildInvoiceHash(input: Omit<InvoiceTerms, "fromDomain">): bigint {
  return hashFields([
    TAG_INVOICE,
    ...packStringToFields(normalizeRef(input.invoiceRef), INVOICE_REF_MAX_LEN),
    normalizeAmount(input.amount),
    ...packStringToFields(normalizeCurrency(input.currency), CURRENCY_MAX_LEN),
  ])
}

/**
 * What the escrow note's `hash` field holds. A claim proves it opens to `(payee, invoice, salt)`
 * against a `From:` domain it verified, so the escrow pays the party that raised the invoice and
 * no one else.
 *
 * The caller must already have gated on a DKIM signature that verifies and is aligned with that
 * `From:` domain, and must have resolved freemail senders to a full address. Nothing here can
 * check either. `buildPaymentIntent` is the gate.
 */
export function buildInvoiceCommitment(input: InvoiceCommitmentInput): bigint {
  const payee = buildPayeeHash(input.fromDomain)
  const invoice = buildInvoiceHash(input)
  return hashFields([TAG_COMMIT, payee, invoice, assertField(input.salt, "salt")])
}

function normalizePayee(fromDomain: string): string {
  const value = fromDomain.trim().toLowerCase().replace(/\.$/, "")
  if (value.length === 0) throw new Error("payee is empty")
  if (value.startsWith("@")) throw new Error(`payee has a stray @: ${value}`)

  const parts = value.split("@")
  if (parts.length > 2) throw new Error(`payee address has more than one @: ${value}`)
  if (!parts[parts.length - 1]!.includes(".")) throw new Error(`payee has no domain: ${value}`)
  return value
}

function normalizeRef(invoiceRef: string): string {
  const ref = invoiceRef.trim()
  if (ref.length === 0) throw new Error("invoice reference is empty")
  return ref
}

function normalizeCurrency(currency: string): string {
  const code = currency.trim().toUpperCase()
  if (!/^[A-Z]{3,8}$/.test(code)) throw new Error(`currency is not a code: ${currency}`)
  return code
}

function normalizeAmount(amount: bigint): bigint {
  if (typeof amount !== "bigint") throw new TypeError("amount must be a bigint of minor units")
  if (amount <= 0n) throw new RangeError("amount must be positive")
  if (amount >= 1n << 128n) throw new RangeError("amount exceeds the escrow's u128 amount field")
  return amount
}
