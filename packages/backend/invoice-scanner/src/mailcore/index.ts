/**
 * The in-service implementation of MailCoreOps, until mail-core ships as its own package.
 *
 * It is here rather than in src/ proper so the extraction is a move, not a rewrite: nothing outside
 * this directory implements DKIM, repair or extraction, and the scan loop still receives it as an
 * argument.
 */

import type { DkimVerdict, InvoiceExtraction } from "../mailCore.js"
import { parseIban, type PayoutHints } from "../pay/payoutDetails.js"
import type {
  ExtractionHint,
  MailCoreOps,
  ParsedHeaders,
  RepairedMessage,
} from "../scan/mailCoreOps.js"
import { repairCandidates, bodyHash, signatures, signedBody, verify } from "./dkim.js"
import { address, domainOf, header, split, textParts } from "./mime.js"
import { classify, decimal, reference } from "./classify.js"
import { payoutInBody } from "../pay/payoutDetails.js"
import { triageProvability } from "../../../../mail-extension/src/prove/provability.js"

const parseDate = (value: string | null): Date | null => {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

export function createMailCore(): MailCoreOps {
  return {
    async repairGatewayBodyHash(raw: Uint8Array): Promise<RepairedMessage> {
      const msg = split(raw)
      const sig = msg ? signatures(msg.headers)[0] : undefined
      if (!msg || !sig) return { raw, outcome: { attempted: false, applied: null } }
      const hit = repairCandidates(msg.body).find((c) => bodyHash(c.body, sig.bodyCanon) === sig.bh)
      // The bytes are never rewritten: verification re-runs the same search, and the store keeps
      // what actually arrived.
      return {
        raw,
        outcome: { attempted: true, applied: hit && hit.name !== "none" ? hit.name : null },
      }
    },

    async verifyDkim(message: RepairedMessage): Promise<DkimVerdict> {
      const msg = split(message.raw)
      if (!msg) return { status: "error", reason: "unparseable message" }
      const from = domainOf(address(header(msg.headers, "From")))
      const result = await verify(message.raw, from).catch((e: unknown) => {
        throw e instanceof Error ? e : new Error(String(e))
      })
      if (!result) return { status: "absent" }
      const repair = { attempted: true, applied: result.repair }
      return result.ok
        ? {
            status: "pass",
            signingDomain: result.signingDomain,
            selector: result.selector,
            aligned: result.aligned,
            repair,
          }
        : {
            status: "fail",
            signingDomain: result.signingDomain || null,
            reason: result.reason,
            repair,
          }
    },

    async parseHeaders(raw: Uint8Array): Promise<ParsedHeaders> {
      const msg = split(raw)
      if (!msg) return { subject: null, fromAddress: null, date: null, attachmentCount: 0 }
      return {
        subject: header(msg.headers, "Subject"),
        fromAddress: address(header(msg.headers, "From")),
        date: parseDate(header(msg.headers, "Date")),
        attachmentCount: textParts(msg).attachments,
      }
    },

    async extractInvoice(
      raw: Uint8Array,
      headers: ParsedHeaders,
      hint?: ExtractionHint,
    ): Promise<InvoiceExtraction | null> {
      const msg = split(raw)
      const payeeDomain = domainOf(headers.fromAddress)
      if (!msg || !payeeDomain) return null

      // The signed body, not the delivered one: an amount or an account number read from bytes
      // outside `bh=` is content a relay could have written after signing. Null means nothing here
      // is signed, which the caller's DKIM verdict already says.
      const signed = await signedBody(raw)
      const { parts } = textParts(signed === null ? msg : { headers: msg.headers, body: signed })
      // Prefer the richest part: a plain-text alternative usually restates less than the HTML.
      const body = parts.sort((a, b) => b.length - a.length)[0] ?? ""
      const pick = classify(body)
      const ref = reference(headers.subject) ?? reference(body)

      // An invoice is something with a payable total. A message with a reference but no amount is
      // a notification about an invoice, not one, and it cannot be acted on — so it is not stored.
      // A total the client read out of an attachment stands in when the text parts name none: the
      // classifier scored nothing, which the zero margin and candidate count say.
      if (!pick) {
        if (!hint) return null
        return {
          payeeDomain,
          amount: {
            value: hint.amount.value,
            currency: hint.amount.currency,
            margin: 0,
            candidates: 0,
          },
          reference: ref ?? hint.reference ?? null,
          dueDate: null,
          payout: payoutFromHint(hint),
        }
      }

      return {
        payeeDomain,
        amount: pick
          ? {
              value: decimal(pick.cents),
              currency: pick.currency,
              margin: pick.margin,
              candidates: pick.candidates,
            }
          : null,
        reference: ref,
        dueDate: null,
        // The same body the classifier read the total out of. Whether that signature verified is
        // the caller's gate, not this function's.
        payout: mergePayout(payoutInBody(body), hint ? payoutFromHint(hint) : null),
      }
    },

    async triageProvability(message, dkim) {
      const msg = split(message.raw)
      const signed = msg ? await signedBody(message.raw) : null
      // The leaves hash the canonical bytes, and `c=` is the winning signature's: the one whose
      // `bh=` the signed body reproduces.
      const winner =
        msg && signed !== null
          ? signatures(msg.headers).find((s) => bodyHash(signed, s.bodyCanon) === s.bh)
          : undefined
      return triageProvability({
        aligned: dkim.status === "pass" && dkim.aligned,
        headers: msg?.headers ?? "",
        signedBody: signed,
        canonicalization: winner?.bodyCanon ?? "simple",
      })
    },
  }
}

/** The destination as the client printed it. An IBAN that does not check is not a destination. */
/**
 * The signed text's account is the destination. The page's reading, which is what the payer looked
 * at, fills the holder and the address, and names the account only where the text names none. Two
 * accounts that disagree are no account.
 */
function mergePayout(text: PayoutHints | null, page: PayoutHints | null): PayoutHints | null {
  if (!page) return text
  if (!text) return page
  const pair = (h: PayoutHints) =>
    h.ukAccount ? `${h.ukAccount.accountNumber}/${h.ukAccount.sortCode}` : null
  if (text.iban && page.iban && text.iban.value !== page.iban.value) return null
  if (pair(text) && pair(page) && pair(text) !== pair(page)) return null
  const address = { ...text.address, ...page.address }
  const iban = text.iban ?? page.iban
  const ukAccount = text.ukAccount ?? page.ukAccount
  return {
    ...text,
    ...(iban ? { iban } : {}),
    ...(ukAccount ? { ukAccount } : {}),
    ...(page.accountName ? { accountName: page.accountName } : {}),
    ...(page.accountOwnerType ? { accountOwnerType: page.accountOwnerType } : {}),
    ...(text.bankName ?? page.bankName ? { bankName: text.bankName ?? page.bankName } : {}),
    ...(text.bic ?? page.bic ? { bic: text.bic ?? page.bic } : {}),
    ...(Object.keys(address).length ? { address } : {}),
  }
}

function payoutFromHint(hint: ExtractionHint): PayoutHints | null {
  const out: PayoutHints = {}
  const iban = hint.iban ? parseIban(hint.iban) : null
  if (iban) out.iban = iban
  if (hint.ukAccount) out.ukAccount = hint.ukAccount
  if (hint.accountName) out.accountName = hint.accountName
  if (hint.accountOwnerType) out.accountOwnerType = hint.accountOwnerType
  if (hint.bankName) out.bankName = hint.bankName
  if (hint.bic) out.bic = hint.bic
  if (hint.address) out.address = hint.address
  return out.iban || out.ukAccount ? out : null
}
