/**
 * The invoice the demo pays, and the two message shapes that carry it.
 *
 * The figures and the account are the ones a real DUE sandbox transfer was created against - the
 * transfer captured in `packages/backend/invoice-scanner/test/fixtures/due/deliveredEvents.json`
 * pays EUR 101.95 to this IBAN - so the two halves of the join are talking about the same payment
 * rather than two numbers that happen to be equal.
 *
 * `101.95 EUR` and not `EUR 101.95`: the leaf sweep admits a figure led by a currency SYMBOL or
 * trailed by an ISO code, and a leading code is neither. `85.67 + 16.28 = 101.95` because the
 * classifier's strongest feature is a figure being the sum of two others, and an invoice whose
 * total is not its own sum is a worse test of the classifier than of the demo.
 */

export const INVOICE = {
  payee: "Nordwind GmbH",
  reference: "INV-2026-0413",
  currency: "EUR",
  /** Minor units, which is what a claim carries. */
  totalMinor: 10195n,
  total: "101.95",
  net: "85.67",
  vat: "16.28",
  /** Electronic form. The printed form below groups it in fours, the way an invoice does. */
  iban: "DE89370400440532013000",
  ibanPrinted: "DE89 3704 0044 0532 0130 00",
  /** The domain that signs, and the address it signs for. Both live in the corpus key set. */
  domain: "acme.com",
  selector: "s1",
  from: "billing@acme.com",
  to: "payables@example.com",
  subject: "Invoice INV-2026-0413 from Nordwind GmbH",
} as const

/** The document, as one page prints it. The same lines fill the PDF and the printed-body shape. */
export const INVOICE_LINES: readonly string[] = [
  INVOICE.payee,
  "Hafenstrasse 12, 20457 Hamburg, Germany",
  "",
  `Invoice No: ${INVOICE.reference}`,
  "Date: 9 September 2026",
  "",
  `Consulting services, August 2026     ${INVOICE.net} EUR`,
  `VAT 19%                              ${INVOICE.vat} EUR`,
  `Total due                           ${INVOICE.total} EUR`,
  "",
  "Payable by SEPA transfer:",
  `IBAN: ${INVOICE.ibanPrinted}`,
  `Account name: ${INVOICE.payee}`,
]

/**
 * The same invoice with the remittance block written the way a payout provider files an account:
 * every line labelled. `INVOICE_LINES` prints the address as a letterhead, which a reader passes
 * over, so a payment of it stops at the wallet route.
 */
export const INVOICE_LINES_FILED: readonly string[] = [
  ...INVOICE_LINES,
  "Address: Hafenstrasse 12",
  "City: Hamburg",
  "Postal code: 20457",
  "Country: DEU",
]
