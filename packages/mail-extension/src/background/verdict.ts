/**
 * One message, verified and read, for the card in the thread.
 *
 * Everything the card shows comes from `verification.signedBody` — the bytes whose hash matched
 * `bh=`, after whatever gateway repair was needed to reproduce them. Never the delivered bytes: a
 * total or an account read outside the signature is a number a relay could have written, and the
 * card's whole job is to say what the supplier signed.
 */

import { isVerifiedSender, payoutInBody, split, verifyMessage } from "@obsidion/mail-core"

import { getRawMessage } from "../gmail/client"
import { extractInvoice } from "../invoice/extract"
import type { MessageVerdict } from "./messages"

/** Outcomes where a signature verified. Alignment is a separate question, asked separately. */
const VERIFIED = new Set(["verified-and-aligned", "verified-but-unaligned"])

export async function verdictFor(id: string): Promise<MessageVerdict> {
  const raw = await getRawMessage(id)
  // A mailbox holds invoices older than any signer's x= window, and refusing them unread reports
  // "not verified" for mail that verifies fine. Expiry is reported instead, on the card.
  const verification = await verifyMessage(raw, { allowExpired: true })

  const winner = verification.signatures.find((s) => VERIFIED.has(s.outcome))
  const signed = winner !== undefined
  const aligned = isVerifiedSender(verification)

  const verdict: MessageVerdict = {
    id,
    signed,
    aligned,
    signingDomain: winner?.signingDomain ?? null,
    payeeDomain: verification.fromDomain,
    reason: verification.reason,
    outcome: verification.outcome,
    repair: verification.repair ?? null,
    tail: verification.outcome === "hash-mismatch" ? tailOf(raw) : null,
    amount: null,
    reference: null,
    iban: null,
    expiredAt: winner?.expiresAt ? new Date(winner.expiresAt * 1000).toISOString() : null,
  }

  // Only an aligned pass is the supplier's own word, so only then is anything worth reading.
  if (!aligned || !verification.signedBody) return verdict

  const invoice = await extractInvoice(raw)
  const payout = payoutInBody(verification.signedBody)

  return {
    ...verdict,
    amount:
      invoice?.totalAmount && invoice.currency
        ? { value: invoice.totalAmount, currency: invoice.currency }
        : null,
    reference: invoice?.reference ?? null,
    iban: payout?.iban.value ?? null,
  }
}

/** The end of the delivered body, where an appended footer lands. Nothing else is worth showing. */
function tailOf(raw: Uint8Array): { bytes: number; crlf: boolean; text: string } | null {
  const message = split(raw)
  if (!message) return null
  return {
    bytes: message.body.length,
    crlf: message.body.includes("\r\n"),
    text: message.body.slice(-400),
  }
}
