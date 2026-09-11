/**
 * The synthetic corpus. No real mail: every message here is built from scratch and signed with a
 * locally generated key, so nothing from anyone's mailbox is ever committed.
 *
 * Each case names the rule it exists to break. A verifier that consumes header fields top-down, or
 * that empties `b=` on the wrong DKIM-Signature, passes the easy cases and fails these.
 */

import type { Canon, Field, SignOptions } from "./sign.js"

export interface Case {
  name: string
  /** The rule the vector pins. */
  pins: string
  fields: Field[]
  body: string
  /** One entry per DKIM-Signature, in the order they appear at the top of the message. */
  signatures: (SignOptions & { overBody?: string })[]
  /** The verdict the reference is expected to give. Generation fails if it gives another. */
  expect: { ok: boolean; reason: string }
  /** The From domain, as the scanner derives it. */
  fromDomain: string
}

const DOMAIN = "telcom.example"
const SELECTOR = "s2026"
const FROM = "Harbour Freight Billing <billing@telcom.example>"
const TO = "accounts@buyer.example"
const DATE = "Tue, 07 Apr 2026 09:14:22 +0000"

const base = (headerCanon: Canon, bodyCanon: Canon): SignOptions => ({
  domain: DOMAIN,
  selector: SELECTOR,
  h: ["from", "to", "subject", "date"],
  headerCanon,
  bodyCanon,
  t: 1775553262,
})

const PLAIN = "Your March statement is attached.\r\nHarbour Freight Ltd\r\n"

/** RFC 2046 needs one, and `zkEmail::part` scopes its scan to a part cut on the signed one. */
const BOUNDARY = "=_Part_9f2a1c7b4e8d"

/** Nine currency figures, one payable total. Mirrors the shape of a real supplier's invoice. */
export const INVOICE_HTML = [
  '<html><body style="font-family:Arial,sans-serif">',
  "<h1>Harbour Freight Ltd</h1>",
  "<p>Invoice #TC-2026-04417</p>",
  "<p>Billing period 1 to 31 March 2026</p>",
  '<table cellpadding="6">',
  "<tr><td>Business broadband, 12 month term</td><td>£429.00</td></tr>",
  "<tr><td>Managed router rental</td><td>£165.00</td></tr>",
  "<tr><td>Static IP block</td><td>£16.00</td></tr>",
  "<tr><td>Out of hours support</td><td>£24.00</td></tr>",
  "<tr><td>Subtotal</td><td>£620.00</td></tr>",
  "<tr><td>VAT at 20%</td><td>£124.00</td></tr>",
  "<tr><td><strong>Total due</strong></td><td><strong>£744.00</strong></td></tr>",
  "</table>",
  '<div style="margin-top:18px;padding:12px;border:1px solid #cccccc;background:#f6f6f6">',
  "Amount due by 14 April 2026: £744.00",
  "</div>",
  "<p>Pay by bank transfer quoting the invoice number. Late payment carries interest at the",
  "statutory rate. Our registered office is 4 Wharf Road, Bristol. Company number 09912847.</p>",
  // The destination the circuit's own scan has to find. A UK invoice prints the pair and no IBAN,
  // and `invoice_destination::finalize` refuses a body that names neither, so a fixture without
  // one cannot be proved at all.
  "<p>Sort code: 60-16-13<br>Account number: 31926819<br>Account name: Harbour Freight Ltd</p>",
  "<p>Balance due £744.00. Thank you for your business.</p>",
  "</body></html>",
  "",
].join("\r\n")

/**
 * The invoice as a MIME multipart, which is the only shape the circuit reads.
 *
 * `zkEmail::part` cuts its scan window at delimiters carrying the boundary the signed Content-Type
 * declares, so a body that declares none has no text part to scope and no proof. A real invoice is
 * a multipart whatever else it is; the plain-bodied cases below pin header rules and stop at the
 * reference verifier, which does not care.
 */
export const INVOICE_BODY = [
  `--${BOUNDARY}`,
  'Content-Type: text/html; charset="iso-8859-1"',
  "Content-Transfer-Encoding: 8bit",
  "",
  INVOICE_HTML,
  `--${BOUNDARY}--`,
  "",
].join("\r\n")

export const CASES: Case[] = [
  {
    name: "relaxed-relaxed",
    pins: "the ordinary path: relaxed header and body canonicalisation",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    signatures: [base("relaxed", "relaxed")],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
  {
    name: "relaxed-simple",
    pins: "simple body canonicalisation, where trailing whitespace inside a line is signed",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: "Your March statement is attached.  \r\nHarbour Freight Ltd\t\r\n",
    signatures: [base("relaxed", "simple")],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
  {
    name: "repeated-header-once-in-h",
    pins: "bottom-up consumption: two Received fields, h= names it once, the LAST one is signed",
    fields: [
      { name: "Received", value: " from mx1.telcom.example by mx.buyer.example; Tue, 07 Apr 2026 09:14:20 +0000" },
      { name: "Received", value: " from out.telcom.example by mx1.telcom.example; Tue, 07 Apr 2026 09:14:19 +0000" },
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    signatures: [{ ...base("relaxed", "relaxed"), h: ["from", "to", "subject", "date", "received"] }],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
  {
    name: "absent-header-in-h",
    pins: "a name in h= with no instance in the message contributes nothing, not an empty field",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    signatures: [
      { ...base("relaxed", "relaxed"), h: ["from", "to", "subject", "date", "reply-to", "reply-to"] },
    ],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
  {
    name: "two-signatures",
    pins: "b= is emptied on the signature being verified, not on the first DKIM-Signature field",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    // The first signature covers a body that is not the delivered one, so it fails on bh= and the
    // verifier moves to the second. Stripping b= from field zero then produces the wrong preimage.
    signatures: [
      { ...base("relaxed", "relaxed"), overBody: "A different body.\r\n" },
      base("relaxed", "relaxed"),
    ],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
  {
    name: "folded-header",
    pins: "a value folded across three lines canonicalises to one line under relaxed",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      {
        name: "Subject",
        value: " March statement for account\r\n TC-2026-04417, covering broadband,\r\n\trouter rental and support",
      },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    signatures: [base("relaxed", "relaxed")],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
  {
    name: "l-tag",
    pins: "an l= body-length limit is rejected outright, since it lets content be appended after signing",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    signatures: [{ ...base("relaxed", "relaxed"), l: 46 }],
    expect: { ok: false, reason: "l= tag rejected" },
    fromDomain: "telcom.example",
  },
  {
    name: "expired-x",
    pins: "x= in the past fails before the body is ever hashed",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    signatures: [{ ...base("relaxed", "relaxed"), t: 1699996400, x: 1700000000 }],
    expect: { ok: false, reason: "signature expired" },
    fromDomain: "telcom.example",
  },
  {
    name: "subdomain-alignment",
    pins: "d= on a subdomain of the From domain is organizationally aligned",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " March statement" },
      { name: "Date", value: ` ${DATE}` },
    ],
    body: PLAIN,
    signatures: [{ ...base("relaxed", "relaxed"), domain: `mail.${DOMAIN}` }],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
  {
    name: "invoice-nine-figures",
    pins: "nine currency figures, one payable total: 744.00 by label, repetition and subtotal + tax",
    fields: [
      { name: "From", value: ` ${FROM}` },
      { name: "To", value: ` ${TO}` },
      { name: "Subject", value: " Invoice: TC-2026-04417 from Harbour Freight" },
      { name: "Date", value: ` ${DATE}` },
      { name: "MIME-Version", value: " 1.0" },
      { name: "Content-Type", value: ` multipart/mixed; boundary="${BOUNDARY}"` },
    ],
    body: INVOICE_BODY,
    signatures: [
      {
        ...base("relaxed", "relaxed"),
        h: ["from", "to", "subject", "date", "mime-version", "content-type"],
      },
    ],
    expect: { ok: true, reason: "verified" },
    fromDomain: "telcom.example",
  },
]
