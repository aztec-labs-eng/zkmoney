/**
 * What the payee receives, and what lets them take it.
 *
 * The link is delivered by the payer replying in the invoice thread, so it travels to the address
 * that sent the invoice and over the payer's own mailbox. This service emails nobody.
 *
 * ## Only the invoice's own signing domain can claim
 *
 * Six links. The escrow is gated on a key the invoice sender holds — their DKIM private key — and
 * on nothing an identity provider can mint.
 *
 * 1. **DKIM alignment** — `AlignedInvoice` is reachable only through a verified signature whose
 *    `d=` matches the From domain. Remove it and the payee domain is an unsigned header: anyone who
 *    can write a From line names themselves the supplier.
 * 2. **`commitment.payee`** — the escrow locks to `H("eip/payee", domain)`, the field the
 *    commitment already carries. One hash for what the payer paid and what the payee unlocks, so
 *    the two cannot drift.
 * 3. **The claimer's challenge** — `H("eip/challenge", intentId, claimer)`, minted in the claim
 *    page once a wallet exists. Remove it and a reply is spendable by whoever reads it.
 * 4. **The payee's reply** — carries that challenge in its Subject and is DKIM-signed by the payee
 *    domain. The Subject must appear in the signature's `h=`, or the challenge is unsigned and a
 *    relay rewrites it.
 * 5. **The claim circuit** — verifies that signature under a key registry and exposes the payee
 *    field and the claimer as public inputs. Remove it and the escrow trusts a backend's word about
 *    an email, which makes that backend the thing worth compromising.
 * 6. **The escrow's `claim`** — pays only when the proof's payee field equals the committed one,
 *    and pins the recipient to public input 0, so a valid proof cannot be front-run.
 *
 * `verifyClaimReply` below is link 4 in TypeScript: the same checks the circuit will constrain, run
 * on the witness. It decides what to prove, never what to pay.
 *
 * ## Why this service may hold the escrow link at all
 *
 * The fragment is a reconstruction payload, not a bearer key: it finds the note, it cannot spend
 * it. Links 3-6 stand between anyone holding this record and the money.
 *
 * ## Replay
 *
 * The escrow address derives from the fragment's own secret and init hash, so a link points at one
 * escrow and there is nothing to repoint. A reply's challenge names one claimer at one intent, so
 * it verifies nowhere else. The note nullifies on the first spend, and outside
 * `claimableFrom..claimableUntil` the escrow refunds the payer.
 *
 * `buildClaimLink` is the only writer of both halves of a record, so the description a payee is
 * shown and the escrow they are handed cannot disagree. `claimToken` is a capability over the
 * description, not over the money.
 */

import { timingSafeEqual } from "node:crypto"

import { aligned, signatures, verify } from "../mailcore/dkim.js"
import type { AlignedInvoice } from "./aligned.js"
import { payoutInBody, type PayoutHints } from "./payoutDetails.js"
import { verifyCommitment, type CommittedAmount, type PaymentCommitment } from "./commitment.js"
import {
  domainSeparator,
  packStringBound,
  poseidon2,
  randomSalt,
  toFieldHex,
  type FieldHex,
} from "./fields.js"
import { assertBaseUnits, fromBaseUnits, type TokenRef } from "./token.js"

/** Where the claim page is served. `buildClaimLink` and the router have to agree on it. */
export const CLAIM_BASE_PATH = "/claim"

/** The path the shipped wallet claim flow answers on, on the paylink origin. */
const PAYLINK_CLAIM_PATH = "/claim"

/** Bounds pinned to the claim circuit. Widening one changes every challenge under it. */
export const INTENT_ID_MAX_LEN = 64
export const CLAIMER_MAX_LEN = 66

const SEP_CHALLENGE = domainSeparator("eip/challenge")

/** What the payee's reply must carry in its Subject, ahead of the challenge. */
export const CLAIM_SUBJECT_TAG = "zk.money claim"

/**
 * Binds one link to one claimer. Minted in the claim page, because only the payee knows the address
 * the money should land in — which is why the payer's reply carries the link and not this.
 */
export function claimChallenge(intentId: string, claimer: string): string {
  const field = poseidon2([
    SEP_CHALLENGE,
    ...packStringBound(intentId, INTENT_ID_MAX_LEN, "intent id"),
    ...packStringBound(claimer, CLAIMER_MAX_LEN, "claimer address"),
  ])
  return Buffer.from(toFieldHex(field).slice(2), "hex").toString("base64url")
}

export function claimSubject(challenge: string): string {
  return `${CLAIM_SUBJECT_TAG} ${challenge}`
}

/** The challenge a Subject carries, or null. Anchored, so a challenge quoted in prose is not one. */
export function challengeInSubject(subject: string): string | null {
  const escaped = CLAIM_SUBJECT_TAG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return (
    subject.match(new RegExp(`${escaped}\\s+([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])`))?.[1] ?? null
  )
}

export interface ClaimLink {
  intentId: string
  /** The paylink escrow holding the settled funds. */
  escrowAddress: string
  /** Completes the escrow's address for the claimer. */
  partialAddress: string
  /** The link secret. Reaches the payee only over the address the invoice was sent from. */
  secret: FieldHex
  /** The payee field the escrow locks to. Equal to the commitment's, never rebuilt from a string. */
  payeeLock: FieldHex
  /** The domain whose DKIM key must sign the claiming reply. */
  payeeDomain: string
  /** Where the payer's reply goes. A delivery address, never a lock. */
  replyTo: string
  token: TokenRef
  /** Base units the escrow holds — the exact output of the settlement swap. */
  amount: string
  /** Unix seconds. Outside the window the escrow refunds to the payer instead. */
  claimableFrom: number
  claimableUntil: number
  /** Ties the claim to the invoice it settles. */
  commitment: FieldHex
  /** The link as the payee sees it. The escrow is reached only through the page it opens. */
  url: string
  /** Buys the description at `url`, nothing else. Rides that link's fragment, so it reaches no log. */
  claimToken: FieldHex
  /** The shipped paylink link, verbatim. The only handoff out of the claim page. */
  walletUrl: string
}

const ADDRESS = /^[^\s<>@]+@([^\s<>@]+)$/

/**
 * Where the payer replies. Rejects a From address outside the payee domain that alignment verified,
 * so a forwarded or rewritten header cannot redirect the link.
 */
export function replyToAddress(invoice: AlignedInvoice): string {
  const raw = invoice.fromAddress?.match(/<([^>]+)>/)?.[1] ?? invoice.fromAddress ?? ""
  const email = raw.trim().toLowerCase()
  const domain = email.match(ADDRESS)?.[1]
  if (!domain) throw new TypeError(`invoice ${invoice.gmailMessageId} has no usable From address`)
  if (domain !== invoice.extraction.payeeDomain.toLowerCase()) {
    throw new TypeError(`From address ${email} is outside the payee domain`)
  }
  return email
}

/** Uniform over the field, like a salt. The payee's half of the lookup. */
export function newClaimToken(): FieldHex {
  return randomSalt()
}

/** Constant-time, and false rather than a throw for anything that is not a field hex. */
export function claimTokenMatches(presented: string, expected: FieldHex): boolean {
  if (typeof presented !== "string" || presented.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(presented, "utf8"), Buffer.from(expected, "utf8"))
}

function assertOrigin(raw: string, label: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new TypeError(`${label} must be an absolute URL (got ${JSON.stringify(raw)})`)
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1"
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new TypeError(`${label} must be https (got ${url.protocol})`)
  }
  return url.origin
}

/**
 * The link `PaylinkService.generatePaymentLink` returned, pinned to the wallet origin the operator
 * configured. Unpinned it is a redirect: the page names an honest escrow over a button that opens
 * an attacker's. The fragment stays opaque — decoding it would be a second copy of the codec.
 */
export function assertPaylinkUrl(raw: string, walletOrigin: string): string {
  const expected = assertOrigin(walletOrigin, "wallet origin")
  const origin = assertOrigin(raw, "paylink url")
  if (origin !== expected) {
    throw new TypeError(`paylink url is on ${origin}, not the wallet origin ${expected}`)
  }
  const url = new URL(raw)
  if (url.pathname !== PAYLINK_CLAIM_PATH) {
    throw new TypeError(`paylink url must be ${PAYLINK_CLAIM_PATH} (got ${url.pathname})`)
  }
  if (url.search) throw new TypeError("paylink url must carry no query")
  const fragment = url.hash.replace(/^#/, "")
  if (!fragment) throw new TypeError("paylink url has no fragment — the escrow rides there")
  return `${origin}${PAYLINK_CLAIM_PATH}#${fragment}`
}

export interface ClaimLinkInput {
  intentId: string
  invoice: AlignedInvoice
  commitment: PaymentCommitment
  escrowAddress: string
  partialAddress: string
  secret: FieldHex
  token: TokenRef
  amount: string
  claimableFrom: number
  claimableUntil: number
  /** What `PaylinkService.generatePaymentLink` returned for this escrow. */
  paylinkUrl: string
  /** Origin this service serves the claim page from. */
  claimOrigin: string
  /** Origin the wallet serves paylinks from. `paylinkUrl` is pinned to it. */
  walletOrigin: string
  /** Minted when absent. Passed in only to rebuild a link that was already sent. */
  claimToken?: FieldHex
}

export function buildClaimLink(input: ClaimLinkInput): ClaimLink {
  if (input.claimableUntil <= input.claimableFrom) {
    throw new RangeError(`claim window ${input.claimableFrom}-${input.claimableUntil} is empty`)
  }
  if (!verifyCommitment(input.commitment)) {
    throw new TypeError(`commitment for ${input.intentId} does not match its own preimage`)
  }
  const replyTo = replyToAddress(input.invoice)
  // The page names the commitment's payee; the escrow pays the invoice's. One record, one payee.
  if (input.commitment.preimage.payeeDomain !== input.invoice.extraction.payeeDomain) {
    throw new TypeError(
      `commitment names ${input.commitment.preimage.payeeDomain}, invoice names ${input.invoice.extraction.payeeDomain}`,
    )
  }
  const claimToken = input.claimToken ?? newClaimToken()
  const origin = assertOrigin(input.claimOrigin, "claim origin")
  return {
    intentId: input.intentId,
    escrowAddress: input.escrowAddress,
    partialAddress: input.partialAddress,
    secret: input.secret,
    payeeLock: input.commitment.payee,
    payeeDomain: input.commitment.preimage.payeeDomain,
    replyTo,
    token: input.token,
    amount: assertBaseUnits(input.amount, "claim amount"),
    claimableFrom: input.claimableFrom,
    claimableUntil: input.claimableUntil,
    commitment: input.commitment.commitment,
    url: `${origin}${CLAIM_BASE_PATH}/${encodeURIComponent(input.intentId)}#${claimToken}`,
    claimToken,
    walletUrl: assertPaylinkUrl(input.paylinkUrl, input.walletOrigin),
  }
}

/** The reply the payer sends into the invoice thread. Gmail threads it from `threadId`. */
export interface ClaimReplyDraft {
  to: string
  subject: string
  body: string
}

export function buildReplyDraft(link: ClaimLink, invoiceSubject: string | null): ClaimReplyDraft {
  const subject = invoiceSubject?.trim() || "your invoice"
  return {
    to: link.replyTo,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    body: [
      `This invoice has been paid. Collect it here:`,
      ``,
      link.url,
      ``,
      `The page gives you one line to reply with. Replying from this address is what releases the`,
      `money, so nobody else can collect it.`,
      ``,
      `Open by ${new Date(link.claimableUntil * 1000).toUTCString()}.`,
    ].join("\n"),
  }
}

/** Why a reply is not a claim. Reported as-is: a payee reading it has to be able to act on it. */
export type ClaimRejection =
  | "no dkim signature"
  | "dkim did not verify"
  | "signing domain is not the payee's"
  | "subject is not signed"
  | "no challenge in the subject"
  | "challenge is for another claimer"

/** The witness the claim circuit proves. Produced only from a reply that passed every check. */
export interface ClaimAuthorization {
  intentId: string
  /** The L2 account the escrow pays. Bound into the challenge, so it is not the prover's choice. */
  claimer: string
  payeeLock: FieldHex
  signingDomain: string
  selector: string
  challenge: string
  /**
   * A bank account named in the reply itself, which overrides the one printed on the invoice only
   * when a payer accepts the change. Read out of the body the signature covers, never from the
   * delivered bytes: details outside `bh=` are what a relay could have written.
   */
  payout: PayoutHints | null
}

export interface ClaimReplyInput {
  /** The reply exactly as delivered. The signature is over these bytes. */
  raw: Uint8Array
  link: ClaimLink
  /** The address the claim page minted the challenge for. */
  claimer: string
}

/**
 * Link 4, on the witness. `Subject` must be in the signature's `h=`, or the challenge is a header a
 * relay can rewrite and the binding to a claimer is worth nothing.
 */
export async function verifyClaimReply(
  input: ClaimReplyInput,
): Promise<ClaimAuthorization | ClaimRejection> {
  const { link, claimer } = input
  const headers =
    Buffer.from(input.raw)
      .toString("latin1")
      .split(/\r?\n\r?\n/)[0] ?? ""

  const sigs = signatures(headers)
  if (!sigs.length) return "no dkim signature"

  const result = await verify(input.raw, link.payeeDomain)
  if (!result?.ok || result.body === null) return "dkim did not verify"
  if (!result.aligned || !aligned(result.signingDomain, link.payeeDomain)) {
    return "signing domain is not the payee's"
  }

  const sig = sigs.find((s) => s.d === result.signingDomain) ?? sigs[0]!
  if (!sig.h.some((name) => name.toLowerCase() === "subject")) return "subject is not signed"

  const subject = headers.match(/^subject:[ \t]*(.*(?:\r?\n[ \t].*)*)/im)?.[1] ?? ""
  const challenge = challengeInSubject(subject.replace(/\r?\n[ \t]+/g, " "))
  if (!challenge) return "no challenge in the subject"
  if (challenge !== claimChallenge(link.intentId, claimer))
    return "challenge is for another claimer"

  return {
    intentId: link.intentId,
    claimer,
    payeeLock: link.payeeLock,
    signingDomain: result.signingDomain,
    selector: result.selector,
    challenge,
    payout: payoutInBody(result.body),
  }
}

/** What a lane persists per link. The preimage rides along so the page can be re-derived, not trusted. */
export interface ClaimRecord {
  link: ClaimLink
  commitment: PaymentCommitment
}

export type ClaimStatus = "claimable" | "early" | "expired"

export function claimStatus(link: ClaimLink, nowSeconds: number): ClaimStatus {
  if (nowSeconds < link.claimableFrom) return "early"
  if (nowSeconds >= link.claimableUntil) return "expired"
  return "claimable"
}

/** Everything the claim page renders. No secret, and no bare amount. */
export interface ClaimView {
  intentId: string
  /** The domain alignment verified. Everything the escrow locks to derives from it. */
  payeeDomain: string
  /** The mailbox the payer replied to, and the one that must reply back. */
  replyTo: string
  /** Whole, so the evidence tier can never be dropped on the way to a screen. */
  amount: CommittedAmount
  /** What the escrow actually holds, in its own token. */
  escrow: { address: string; amount: string; display: string; symbol: string; decimals: number }
  reference: string | null
  commitment: FieldHex
  claimableFrom: number
  claimableUntil: number
  status: ClaimStatus
  /** Null unless the window is open: outside it the wallet flow can only revert or refund. */
  walletUrl: string | null
}

export class ClaimRecordIntegrityError extends Error {
  constructor(readonly intentId: string) {
    super(`claim record ${intentId} fails its own commitment check`)
    this.name = "ClaimRecordIntegrityError"
  }
}

/** Recomputes rather than trusts: a record edited under the hash serves no page at all. */
export function claimView(record: ClaimRecord, nowSeconds: number): ClaimView {
  const { link, commitment } = record
  if (
    !verifyCommitment(commitment) ||
    commitment.commitment !== link.commitment ||
    commitment.payee !== link.payeeLock
  ) {
    throw new ClaimRecordIntegrityError(link.intentId)
  }
  const status = claimStatus(link, nowSeconds)
  return {
    intentId: link.intentId,
    payeeDomain: commitment.preimage.payeeDomain,
    replyTo: link.replyTo,
    amount: commitment.preimage.amount,
    escrow: {
      address: link.escrowAddress,
      amount: link.amount,
      display: fromBaseUnits(link.amount, link.token.decimals),
      symbol: link.token.symbol,
      decimals: link.token.decimals,
    },
    reference: commitment.preimage.reference,
    commitment: link.commitment,
    claimableFrom: link.claimableFrom,
    claimableUntil: link.claimableUntil,
    status,
    walletUrl: status === "claimable" ? link.walletUrl : null,
  }
}
