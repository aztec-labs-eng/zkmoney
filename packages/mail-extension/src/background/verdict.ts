/**
 * One message, verified and read, for the card in the thread.
 *
 * Everything the card shows comes from `verification.signedBody` — the bytes whose hash matched
 * `bh=`, after whatever gateway repair was needed to reproduce them. Never the delivered bytes: a
 * total or an account read outside the signature is a number a relay could have written, and the
 * card's whole job is to say what the supplier signed.
 */

import {
  binaryToBytes,
  classify,
  coversHeader,
  decimal,
  isVerifiedSender,
  parseCanonicalization,
  parseMessage,
  repairCandidates,
  split,
  verifyMessage,
  wasRebuilt,
} from "@obsidion/mail-core"

import { getRawMessage } from "../gmail/client"
import { record } from "./journal"
import { queueReadInvoice } from "./proveQueue"
import { extractInvoice } from "../invoice/extract"
import { parseTrace, payeeOf, payoutOf, totalOf } from "../invoice/total"
import { triageProvability } from "../prove/provability"
import type { MessageVerdict } from "./messages"

/** Outcomes where a signature verified. Alignment is a separate question, asked separately. */
const VERIFIED = new Set(["verified-and-aligned", "verified-but-unaligned"])

export async function verdictFor(id: string): Promise<MessageVerdict> {
  const raw = await getRawMessage(id)
  const message = split(raw)
  // A mailbox holds invoices older than any signer's x= window, and refusing them unread reports
  // "not verified" for mail that verifies fine. Expiry is reported instead, on the card.
  const verification = await verifyMessage(raw, { allowExpired: true })

  const winner = verification.signatures.find((s) => VERIFIED.has(s.outcome))
  const signed = winner !== undefined
  const aligned = isVerifiedSender(verification)
  // Before a proof is queued, whether one could close: the leaves hash the canonical bytes.
  const provability = await triageProvability({
    aligned,
    headers: message?.headers ?? "",
    signedBody: verification.signedBody,
    canonicalization:
      parseCanonicalization(winner?.tags?.canonicalization ?? null)?.body ?? "simple",
    signingKey: verification.preimage?.publicKey ?? null,
    signedHeader: verification.preimage?.header,
  })

  const verdict: MessageVerdict = {
    id,
    signed,
    aligned,
    signingDomain: winner?.signingDomain ?? null,
    payeeDomain: verification.fromDomain,
    reason: verification.reason,
    outcome: verification.outcome,
    repair: verification.repair ?? null,
    raw: aligned && verification.signedBody ? null : rawOf(raw),
    rebuilt: wasRebuilt(parseMessage(raw).headers),
    log: trace(raw, verification),
    parse: [],
    bodyHash: winner?.tags?.bodyHash ?? null,
    amount: null,
    extraction: null,
    figures: [],
    reference: null,
    iban: null,
    ukAccount: null,
    accountName: null,
    bankName: null,
    bic: null,
    payoutSource: null,
    payee: null,
    expiredAt: winner?.expiresAt ? new Date(winner.expiresAt * 1000).toISOString() : null,
    provability,
  }

  // Only an aligned pass is the supplier's own word, so only then is anything worth reading.
  if (!aligned || !verification.signedBody) return kept(verdict)
  const parse = message ? await parseTrace(message.headers, verification.signedBody) : []

  const invoice = message
    ? await extractInvoice(binaryToBytes(`${message.headers}\r\n\r\n${verification.signedBody}`))
    : null
  const payout = message ? await payoutOf(message.headers, verification.signedBody) : null
  const payee = message ? await payeeOf(message.headers, verification.signedBody) : null
  const total = message ? await totalOf(message.headers, verification.signedBody) : null

  const read: MessageVerdict = {
    ...verdict,
    // The classifier the circuit ports, not the subject-line guess: the card has to show the figure
    // the proof will carry, or a reader confirms one number and pays another.
    amount: total
      ? { value: decimal(total.cents), currency: total.currency, source: total.source }
      : null,
    extraction: invoice
      ? {
          method: invoice.method,
          confidence: invoice.confidence,
          issuer: invoice.issuer,
          dueDate: invoice.dueDate,
          issueDate: invoice.issueDate,
          // The carrier names the document a reader recognises; the embedded XML is inside it.
          filename: invoice.origin.containerFilename ?? invoice.origin.filename,
          warnings: invoice.warnings,
        }
      : null,
    // Minor units are bigint and this crosses extension messaging, so the set is decimal here.
    figures:
      total?.figures.map((figure) => ({
        value: decimal(figure.cents),
        currency: figure.currency,
        picked: figure.cents === total.cents && figure.currency === total.currency,
      })) ?? [],
    reference: invoice?.reference ?? null,
    iban: payout?.iban?.value ?? null,
    ukAccount: payout?.ukAccount ?? null,
    accountName: payout?.accountName ?? null,
    bankName: payout?.bankName ?? null,
    bic: payout?.bic ?? null,
    payoutSource: payout?.source ?? null,
    payee,
    parse,
  }

  // Reading an invoice is what starts proving it: the tree takes minutes, and by the time a reader
  // decides to pay, the proof can already exist. Gated on exactly what puts a Pay button on the
  // card and on a triage that is not `none`, so a message that cannot be paid, or whose proof could
  // never close, is never one being proved. A refusal here — a full queue, a job already held — is
  // not a message that failed to read.
  await queueReadInvoice(
    id,
    verification,
    read.amount !== null && provability.level !== "none",
    message?.headers ?? "",
  ).catch(() => null)

  return kept(read)
}

/** Every verdict the card is given is also journalled, so the popup shows what was actually read. */
function kept(verdict: MessageVerdict): MessageVerdict {
  record(verdict, Date.now())
  return verdict
}

/** Big enough for a real invoice's headers and HTML, small enough to cross extension messaging. */
const RAW_MAX = 512 * 1024

/** The delivered message as it arrived. Latin1, because that is what was hashed. */
function rawOf(raw: Uint8Array): MessageVerdict["raw"] {
  const text = new TextDecoder("latin1").decode(raw)
  return {
    bytes: raw.length,
    crlf: text.includes("\r\n"),
    text: text.slice(0, RAW_MAX),
    truncated: text.length > RAW_MAX,
  }
}

/** Every step, in the order it ran, short enough to read at a glance. */
function trace(raw: Uint8Array, v: Awaited<ReturnType<typeof verifyMessage>>): string[] {
  const message = split(raw)
  const out = [
    `fetched ${raw.length} bytes`,
    `body ${message?.body.length ?? 0} bytes, ${message?.body.includes("\r\n") ? "CRLF" : "LF"}`,
    `from ${v.fromAddress ?? "?"} (${v.fromDomain ?? "no domain"})`,
    `${v.signatures.length} DKIM-Signature header${v.signatures.length === 1 ? "" : "s"}`,
    // Which reconstructions were even built. A gateway this module does not recognise shows up
    // here as "none" alone, which is a different problem from one whose strip missed by a byte.
    `repairs tried: ${repairCandidates(message?.body ?? "")
      .map((r) => r.name)
      .join(", ")}`,
  ]
  if (wasRebuilt(parseMessage(raw).headers)) {
    out.push("! a gateway re-serialised this message: a receiver header carries encoded words")
  }
  for (const [i, s] of v.signatures.entries()) {
    out.push(
      `[${i}] d=${s.signingDomain ?? "?"} s=${s.selector ?? "?"} a=${s.algorithm ?? "?"}`,
      `[${i}] body hash ${s.bodyHash}${s.repair ? ` after repair "${s.repair}"` : ""}`,
      `[${i}] alignment ${
        s.alignment ? `${s.alignment.mode}${s.alignment.aligned ? "" : ", NOT aligned"}` : "none"
      }` + `${s.testingMode ? " (key is t=y, testing)" : ""}`,
      `[${i}] dnssec ${s.dnssecValidated ? "validated" : "unvalidated"}`,
      // The boundary lives in Content-Type. A signature that leaves it out signs the bytes while
      // letting a relay restate how they divide into parts.
      `[${i}] content-type ${coversHeader(s, "content-type") ? "signed" : "NOT SIGNED"}`,
      `[${i}] -> ${s.outcome}: ${s.reason}`,
    )
  }
  out.push(`= ${v.outcome}: ${v.reason}`)
  return out
}
