/**
 * Sample rows for the standalone preview. Development only: nothing here ships, and the producing
 * modules replace all of it. The set is chosen to exercise every state the screen has to survive,
 * including the two the design exists for: a valid signature from the wrong domain, and a payee
 * with no history.
 */
import { totalsByCurrency } from "./totals"
import type { InvoiceRow, SettlementQuote } from "./types"

const MONTH = 30 * 24 * 60 * 60 * 1000

export const PREVIEW_ROWS: InvoiceRow[] = [
  {
    id: "inv-1",
    payeeName: "Northwind Supplies",
    payeeDomain: "northwind-supplies.eu",
    amount: "1240.00",
    currency: "EUR",
    reference: "INV-2026-0181",
    verification: { status: "aligned", signingDomain: "northwind-supplies.eu" },
    extraction: { method: "factur-x", confidence: "high" },
    history: { kind: "known", paidCount: 9, lastPaidAt: Date.now() - MONTH },
    sourceSubject: "Invoice INV-2026-0181 for August deliveries",
  },
  {
    id: "inv-2",
    payeeName: "Harbour Freight Ltd",
    payeeDomain: "harbourfreight.co.uk",
    amount: "980.00",
    currency: "EUR",
    reference: "HF-88213",
    verification: {
      status: "unaligned",
      signingDomain: "mailer-b7.sendgrid.net",
      payeeDomain: "harbourfreight.co.uk",
    },
    history: { kind: "known", paidCount: 4, lastPaidAt: Date.now() - 2 * MONTH },
    sourceSubject: "Your invoice is ready",
  },
  {
    id: "inv-3",
    payeeName: "Castellan Legal",
    payeeDomain: "castellanlegal.com",
    amount: "460.50",
    currency: "EUR",
    reference: "CL-2026-44",
    verification: { status: "aligned", signingDomain: "castellanlegal.com" },
    history: { kind: "known", paidCount: 2, lastPaidAt: Date.now() - 5 * MONTH },
  },
  {
    id: "inv-4",
    payeeName: "Ridgeway Print",
    payeeDomain: "ridgewayprint.co.uk",
    amount: "320.00",
    currency: "GBP",
    reference: "RP-1179",
    verification: {
      status: "unverified",
      outcome: "selector-missing",
      payeeDomain: "ridgewayprint.co.uk",
    },
    extraction: { method: "heuristic", confidence: "low" },
    history: { kind: "known", paidCount: 1, lastPaidAt: Date.now() - 8 * MONTH },
    sourceSubject: "invoice attached",
  },
  {
    id: "inv-5",
    payeeName: "Alverta Studio",
    payeeDomain: "alvertastudio.de",
    amount: "2400.00",
    currency: "EUR",
    reference: "AS-0007",
    verification: { status: "aligned", signingDomain: "alvertastudio.de" },
    history: { kind: "first-time" },
    sourceSubject: "Invoice AS-0007, brand refresh phase 1",
  },
  {
    id: "inv-6",
    payeeName: "Northwynd Supplies",
    payeeDomain: "northwynd-supplies.eu",
    amount: "519.90",
    currency: "EUR",
    reference: "INV-2026-0182",
    verification: {
      status: "unaligned",
      signingDomain: "bulk.mailrelay-04.com",
      payeeDomain: "northwynd-supplies.eu",
    },
    history: { kind: "first-time" },
    sourceSubject: "Updated bank details for invoice INV-2026-0182",
  },
  {
    id: "inv-7",
    payeeName: "Delta Logistics",
    payeeDomain: "deltalogistics.nl",
    amount: "1875.00",
    currency: "EUR",
    reference: "DL-33417",
    verification: { status: "tampered", payeeDomain: "deltalogistics.nl" },
    history: { kind: "known", paidCount: 6, lastPaidAt: Date.now() - 3 * MONTH },
    sourceSubject: "RE: Invoice DL-33417 amended",
  },
]

/** Rough FX for the preview only. The real quote comes from the settlement module. */
const TO_USDC: Record<string, number> = { EUR: 1.09, GBP: 1.27 }

/** Stand-in quote so the preview shows real arithmetic instead of a hardcoded figure. */
export function previewQuote(rows: readonly InvoiceRow[]): SettlementQuote | null {
  if (rows.length === 0) return null
  const outputs = totalsByCurrency(rows).map((total) => ({
    amount: total.amount,
    currency: total.currency,
  }))
  const bufferBps = 150
  const input = outputs.reduce((sum, o) => sum + Number(o.amount) * (TO_USDC[o.currency] ?? 1), 0)
  const maxDebit = input * (1 + bufferBps / 10_000)
  return {
    outputs,
    maxDebit: { amount: maxDebit.toFixed(2), currency: "USDC" },
    refundEstimate: { amount: (maxDebit - input).toFixed(2), currency: "USDC" },
    bufferBps,
  }
}
