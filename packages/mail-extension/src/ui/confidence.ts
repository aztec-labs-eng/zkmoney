/**
 * How sure the pay page is that the payment is right: right payee, right account, right amount.
 *
 * Only a proof on this page earns full credit. A fact another party checked earns half; a fact only
 * read earns nothing. 100 means every check is proved, and nothing less reaches it.
 */

import type { Join } from "../pay/join"

export type CheckName = "signature" | "sender" | "account" | "amount" | "currency" | "payout"
export type CheckState = "proved" | "verified" | "read" | "pending" | "standin" | "failed"

export interface Check {
  name: CheckName
  state: CheckState
  /** Replaces the default wording of a missing line. */
  note?: string
}

/** Out of 100. A check that does not apply is dropped and the rest rescale. */
export const WEIGHTS: Record<CheckName, number> = {
  signature: 20,
  sender: 10,
  account: 20,
  amount: 20,
  currency: 10,
  payout: 20,
}

const CREDIT: Record<CheckState, number> = {
  proved: 1,
  verified: 0.5,
  read: 0,
  pending: 0,
  standin: 0,
  failed: 0,
}

export const LABEL: Record<CheckName, string> = {
  signature: "Signature",
  sender: "Sender on invoice",
  account: "Account",
  amount: "Amount",
  currency: "Currency",
  payout: "Payout",
}

export function confidence(checks: readonly Check[]): { score: number; missing: string[] } {
  const total = checks.reduce((n, c) => n + WEIGHTS[c.name], 0)
  if (total === 0) return { score: 0, missing: [] }
  const earned = checks.reduce((n, c) => n + WEIGHTS[c.name] * CREDIT[c.state], 0)
  const missing = checks.filter((c) => c.state !== "proved").map(missingLine)
  const score = missing.length === 0 ? 100 : Math.min(99, Math.floor((earned / total) * 100))
  return { score, missing }
}

export function missingLine(check: Check): string {
  const label = LABEL[check.name]
  switch (check.state) {
    case "verified":
      return `${label}: ${check.note ?? "checked by this browser"}, not proven`
    case "read":
      return `${label}: read, not proven`
    case "pending":
      return `${label}: ${check.note ?? "not proven yet"}`
    case "standin":
      return `${label}: stand-in delivery, not Bridge`
    case "failed":
      return `${label}: ${check.note ?? "does not match"}`
    case "proved":
      return label
  }
}

/** What the page's own proofs, and the browser's DKIM check, have settled. */
export interface Evidence {
  /** DKIM verified and aligned with From. Checked by the browser, never proved here. */
  signed: boolean
  /** The invoice proof, once it lands. */
  invoice: {
    /** The leaves finish at the `bh=` the signature covers. Nothing else counts without it. */
    bound: boolean
    /** Null where the proof did not settle it, e.g. a PDF whose pages did not close. */
    sender: boolean | null
    amount: boolean | null
    account: "same" | "other" | null
  } | null
  /** A bank payout applies: the invoice names an account and the route is not the wallet. */
  bank: boolean
  payout: { stopped: true } | { signedBy: "Bridge" | "this browser"; join: Join } | null
}

export function checks(evidence: Evidence): Check[] {
  const invoice = evidence.invoice?.bound ? evidence.invoice : null
  const out: Check[] = [
    evidence.signed
      ? { name: "signature", state: "verified" }
      : { name: "signature", state: "failed", note: "not the sender's own" },
    invoice?.sender === true
      ? { name: "sender", state: "proved" }
      : invoice?.sender === false
      ? { name: "sender", state: "failed", note: "not on the invoice" }
      : { name: "sender", state: "pending" },
    invoice?.amount === true
      ? { name: "amount", state: "proved" }
      : invoice?.amount === false
      ? { name: "amount", state: "failed", note: "proof found a different figure" }
      : { name: "amount", state: "read" },
    // No proof on this page publishes the invoice's currency; the escrow does, at deposit.
    { name: "currency", state: "read" },
  ]
  if (!evidence.bank) return out

  out.push(
    invoice?.account === "same"
      ? { name: "account", state: "proved" }
      : invoice?.account === "other"
      ? { name: "account", state: "failed", note: "proof names another account" }
      : { name: "account", state: "read" },
  )
  const payout = evidence.payout
  if (payout === null) out.push({ name: "payout", state: "pending" })
  else if ("stopped" in payout)
    out.push({ name: "payout", state: "pending", note: "proof stopped" })
  else if (!payout.join.agrees) {
    out.push({ name: "payout", state: "failed", note: `differs on ${payout.join.on}` })
  } else if (payout.signedBy !== "Bridge") out.push({ name: "payout", state: "standin" })
  else out.push({ name: "payout", state: "proved" })
  return out
}
