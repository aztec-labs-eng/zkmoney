/**
 * One DKIM-signed invoice, built the way the target mailbox delivers one.
 *
 * The signer is the vector corpus's — `circuits/zkEmail/test/vectors/sign.ts` — and its key is the
 * committed throwaway PEM beside it. A second signer written here would only test itself; the point
 * of reusing that one is that the bytes are produced by one implementation of RFC 6376 and read by
 * another.
 *
 * Three properties the run depends on.
 *
 * The HTML part is base64 and the delivered bytes carry a Trustifi footer appended AFTER signing,
 * so the body hash fails until `mail-core` searches for the reconstruction that hashes — the
 * headline fact about the target mailbox.
 *
 * A plain-text alternative carries the same figures and the same account. The circuit scans the
 * CANONICALISED SIGNED BODY and does no MIME decoding, so an invoice whose only part is base64 is
 * one the prover refuses for carrying no currency figure while the scanner reads a total out of it
 * perfectly well. The text part is what keeps the two lanes looking at the same invoice.
 *
 * The remittance block sits in both parts, inside the signed body, so the account the money goes to
 * is covered by the same signature as the total.
 */

import { createPrivateKey, createPublicKey } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  assemble,
  sign,
  type Field,
} from "../../../../contracts/circuits/zkEmail/test/vectors/sign.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const KEY_PATH = resolve(
  HERE,
  "../../../../contracts/circuits/zkEmail/test/vectors/testKey.INSECURE.pem",
)

export const PAYEE_DOMAIN = "nordkabel.example"
export const SELECTOR = "s2026"
export const FROM_ADDRESS = `billing@${PAYEE_DOMAIN}`
export const REFERENCE = "NK-2026-00871"
export const IBAN = "DE89370400440532013000"
export const ACCOUNT_NAME = "Nordkabel GmbH"
/** As a human checks one against a bank statement, which is how an invoice prints it. */
export const FORMATTED_IBAN = "DE89 3704 0044 0532 0130 00"
export const TOTAL = "1350.65"
export const CURRENCY = "EUR"

/**
 * Eight currency figures, one payable total, and a labelled remittance block. 1,135.00 + 215.65 is
 * the total, which is the signal a fraudster cannot dodge without the invoice failing to add up.
 */
const HTML = [
  '<html><body style="font-family:Arial,sans-serif">',
  `<h1>${ACCOUNT_NAME}</h1>`,
  `<p>Invoice No: ${REFERENCE}</p>`,
  '<table cellpadding="6">',
  "<tr><td>Fibre backhaul, 12 month term</td><td>€890.00</td></tr>",
  "<tr><td>Managed switch rental</td><td>€180.00</td></tr>",
  "<tr><td>Static IP block</td><td>€25.00</td></tr>",
  "<tr><td>Out of hours support</td><td>€40.00</td></tr>",
  "<tr><td>Subtotal</td><td>€1,135.00</td></tr>",
  "<tr><td>VAT at 19%</td><td>€215.65</td></tr>",
  "<tr><td><strong>Total due</strong></td><td><strong>€1,350.65</strong></td></tr>",
  "</table>",
  "<pre>",
  "Please pay to",
  `IBAN: ${FORMATTED_IBAN}`,
  `Account name: ${ACCOUNT_NAME}`,
  "Address: 4 Hafenstrasse",
  "City: Hamburg",
  "Postal code: 20457",
  "Country: DEU",
  "</pre>",
  "<p>Balance due €1,350.65. Thank you for your business.</p>",
  "</body></html>",
  "",
].join("\r\n")

/**
 * The same invoice in the clear. ISO codes rather than symbols: the circuit reads the signed bytes
 * as latin1, where a UTF-8 euro sign is two bytes and matches nothing.
 */
const TEXT = [
  `${ACCOUNT_NAME}`,
  `Invoice No: ${REFERENCE}`,
  "",
  "Fibre backhaul, 12 month term    890.00 EUR",
  "Managed switch rental            180.00 EUR",
  "Static IP block                   25.00 EUR",
  "Out of hours support              40.00 EUR",
  "Subtotal                       1,135.00 EUR",
  "VAT at 19%                       215.65 EUR",
  "Total due                      1,350.65 EUR",
  "",
  "Please pay to",
  `IBAN: ${FORMATTED_IBAN}`,
  `Account name: ${ACCOUNT_NAME}`,
  "Address: 4 Hafenstrasse",
  "City: Hamburg",
  "Postal code: 20457",
  "Country: DEU",
  "",
  "Balance due 1,350.65 EUR. Thank you for your business.",
  "",
].join("\r\n")

/**
 * The inbound gateway's edit, measured identical across the target mailbox. `mail-core` recognises
 * the marker, so the string is the one that matters; the rest is filler a human would see.
 */
const GATEWAY_FOOTER =
  '<br style="clear: both;"> <br style="clear: both;"> ' +
  '<div id="trustifiTDFooter">Scanned by the inbound gateway.</div>'

/** The width the gateway re-wraps base64 at. The repair reproduces it from the delivered lines. */
const BASE64_WIDTH = 72

const BOUNDARY = "----=_nordkabel_2026_00871"

function base64Lines(text: string): string {
  const b64 = Buffer.from(text, "utf8").toString("base64")
  const lines: string[] = []
  for (let i = 0; i < b64.length; i += BASE64_WIDTH) lines.push(b64.slice(i, i + BASE64_WIDTH))
  return lines.join("\r\n")
}

/** How long the last base64 line of `text` comes out. */
const lastLineWidth = (text: string): number =>
  (4 * Math.ceil(Buffer.byteLength(text, "utf8") / 3)) % BASE64_WIDTH || BASE64_WIDTH

/**
 * Trailing filler so the HTML part ends on a wide base64 line before AND after the gateway appends.
 *
 * `mail-core`'s repair only collects base64 lines of 40 characters or more, so a block ending in a
 * short line is reconstructed without it and the repaired body is wrong. That is a defect in the
 * repair rather than in any invoice; padding past it keeps this run about the payment path.
 */
function filler(): string {
  let pad = ""
  for (let i = 0; i < 512; i++) {
    if (lastLineWidth(HTML + pad) >= 40 && lastLineWidth(HTML + pad + GATEWAY_FOOTER) >= 40) {
      return pad
    }
    pad += " "
  }
  throw new Error("no padding makes both base64 encodings end on a wide line")
}

const HTML_PADDED = HTML + filler()

/** The multipart body, with whatever the gateway appended to the HTML part before delivery. */
function body(appended: string): string {
  return [
    `--${BOUNDARY}`,
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: 7bit",
    "",
    TEXT,
    `--${BOUNDARY}`,
    'Content-Type: text/html; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(HTML_PADDED + appended),
    `--${BOUNDARY}--`,
    "",
  ].join("\r\n")
}

export interface SignedInvoice {
  /** The delivered bytes, footer and all. What Gmail would hand over. */
  raw: Uint8Array
  /** The signer's key, base64 SPKI, for the DNS stub to publish. */
  spki: string
  domain: string
  selector: string
  fromAddress: string
  subject: string
}

export function signedInvoice(
  options: { subject?: string; nowSeconds?: number } = {},
): SignedInvoice {
  const subject = options.subject ?? `Invoice No: ${REFERENCE} from ${ACCOUNT_NAME}`
  const fields: Field[] = [
    { name: "From", value: ` ${ACCOUNT_NAME} Billing <${FROM_ADDRESS}>` },
    { name: "To", value: " payables@acme.example" },
    { name: "Subject", value: ` ${subject}` },
    { name: "Date", value: " Tue, 01 Sep 2026 09:14:22 +0000" },
    { name: "MIME-Version", value: " 1.0" },
    { name: "Content-Type", value: ` multipart/alternative; boundary="${BOUNDARY}"` },
  ]

  const priv = createPrivateKey(readFileSync(KEY_PATH, "utf8"))
  const spki = (createPublicKey(priv).export({ type: "spki", format: "der" }) as Buffer).toString(
    "base64",
  )

  const signed = sign(priv, fields, body(""), {
    domain: PAYEE_DOMAIN,
    selector: SELECTOR,
    h: ["from", "to", "subject", "date", "mime-version", "content-type"],
    headerCanon: "relaxed",
    bodyCanon: "relaxed",
    // Recent, so `x=`-less signatures and the prover's own clock agree the message is live.
    t: (options.nowSeconds ?? Math.floor(Date.now() / 1000)) - 3600,
  })

  return {
    raw: new Uint8Array(
      assemble([{ name: "DKIM-Signature", value: signed.field }, ...fields], body(GATEWAY_FOOTER)),
    ),
    spki,
    domain: PAYEE_DOMAIN,
    selector: SELECTOR,
    fromAddress: FROM_ADDRESS,
    subject,
  }
}

/** What the appended footer says, so the run can show whether unsigned bytes reached extraction. */
export const GATEWAY_FOOTER_MARKER = "Scanned by the inbound gateway."
